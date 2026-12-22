// Selective defensive momentum bot for hourly Solana bars (bars-replay/v1).
//
// Unlike a core portfolio, this bot holds only the four strongest symbols
// by volatility-adjusted trend and is happy to sit in cash: gross exposure
// drops to 30% when the median EMA trend is clearly negative. In a falling
// 72-bar window that cash buffer is exactly what beats buy-and-hold; the
// cost is lagging a broad melt-up, which the 92-99% gross in flat/up
// regimes partly offsets.
//
// Signal: score = (16-bar momentum + 2 * EMA8/EMA28 trend) / hourly vol,
// smoothed 0.35/0.65 so one noisy bar cannot flip the book. Picks need a
// positive score and a non-negative-ish trend. Weights are inverse-vol
// within the picks, capped at 24.5% each. Rebalance every 4 bars with a
// 4% band; a 6% trailing stop is checked every bar. Deterministic: sorted
// symbols, no clock, no randomness.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const CFG = {
  fast: 8,
  slow: 28,
  mom: 16,
  picks: 4,
  band: 0.04,
  step: 4,
  trail: 0.065, // a touch wider than 6%: hourly memecoin bars whipsaw a tight stop
  grossDown: 0.3,
  grossSoft: 0.6,
  cap: 0.245,
  slipBps: 500,
};

interface Series {
  closes: number[];
  fast: number;
  slow: number;
  smoothed: number;
  peak: number;
}

const book = new Map<string, Series>();
let sent = 0;

await runBars({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const symbols = [...state.symbols.keys()].sort();

    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (!meta) continue;
      const close = Number(bar.c) / 10 ** meta.price_scale;
      if (!(close > 0)) continue;
      let s = book.get(bar.symbol);
      if (!s) {
        s = { closes: [], fast: close, slow: close, smoothed: 0, peak: close };
        book.set(bar.symbol, s);
      }
      s.closes.push(close);
      s.fast += (2 / (CFG.fast + 1)) * (close - s.fast);
      s.slow += (2 / (CFG.slow + 1)) * (close - s.slow);
      if (state.positions.has(bar.symbol)) s.peak = Math.max(s.peak, close);
    }
    if (state.warmingUp) return orders;

    const equity = Number(state.equity);
    if (!(equity > 0)) return orders;
    const minNotional = Number(state.hello.fees.min_notional_quote_units);

    // Trailing stop every bar.
    const stopped = new Set<string>();
    for (const symbol of symbols) {
      const pos = state.positions.get(symbol);
      const s = book.get(symbol);
      if (!pos || !s || s.closes.length === 0) continue;
      const close = s.closes[s.closes.length - 1]!;
      if (close <= s.peak * (1 - CFG.trail)) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: CFG.slipBps });
        stopped.add(symbol);
        s.peak = close;
      }
    }

    const seq = state.seq - state.warmupBars;
    const latePush = seq >= 52 && sent < 10; // house minimum bar: 8 trades
    if (seq % CFG.step !== 0 && !latePush) {
      sent += orders.length;
      return orders;
    }
    const band = latePush ? 0.015 : CFG.band;

    interface Signal { score: number; trend: number; vol: number }
    const signals = new Map<string, Signal>();
    for (const symbol of symbols) {
      const s = book.get(symbol);
      if (!s || s.closes.length < 4) continue;
      const h = s.closes;
      const last = h[h.length - 1]!;
      const momentum = last / h[Math.max(0, h.length - 1 - CFG.mom)]! - 1;
      let acc = 0;
      let count = 0;
      for (let i = Math.max(1, h.length - 24); i < h.length; i++) {
        const r = Math.log(h[i]! / h[i - 1]!);
        acc += r * r;
        count++;
      }
      const vol = Math.sqrt(acc / Math.max(1, count));
      const trend = s.fast / s.slow - 1;
      const raw = (momentum + 2 * trend) / Math.max(vol, 0.002);
      s.smoothed = h.length <= 4 ? raw : 0.35 * raw + 0.65 * s.smoothed;
      signals.set(symbol, { score: s.smoothed, trend, vol });
    }

    const want = new Map<string, number>(symbols.map((s) => [s, 0]));
    if (signals.size > 0) {
      const trends = [...signals.values()].map((v) => v.trend).sort((a, b) => a - b);
      const regime = trends[Math.floor(trends.length / 2)]!;
      const gross =
        regime > 0.002 ? 0.99 : regime > -0.002 ? 0.92 : regime > -0.006 ? CFG.grossSoft : CFG.grossDown;
      const ranked = [...signals.entries()].sort((a, b) => b[1].score - a[1].score);
      const picks = ranked
        .slice(0, CFG.picks)
        .filter(([, v]) => v.score > 0 && v.trend > -0.004)
        .map(([symbol]) => symbol);
      let total = 0;
      for (const symbol of picks) total += 1 / Math.max(signals.get(symbol)!.vol, 0.004);
      for (const symbol of picks) {
        const share = 1 / Math.max(signals.get(symbol)!.vol, 0.004) / total;
        want.set(symbol, Math.min(CFG.cap, gross * share));
      }
    }

    // Trim/exit anything above target by more than the band.
    for (const symbol of symbols) {
      const pos = state.positions.get(symbol);
      if (!pos || stopped.has(symbol)) continue;
      const weight = Number(state.value(symbol, pos.qty)) / equity;
      const target = want.get(symbol) ?? 0;
      if (weight > target + band) {
        const frac = Math.min(1, (weight - target) / weight);
        const qty = (pos.qty * BigInt(Math.round(frac * 10000))) / 10000n;
        if (qty > 0n && Number(state.value(symbol, qty)) >= minNotional) {
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: CFG.slipBps });
        }
      }
    }
    // Buys are limited to cash on hand: same-reply sell proceeds do not fund them.
    let cashLeft = state.cash;
    for (const symbol of symbols) {
      if (stopped.has(symbol)) continue;
      const pos = state.positions.get(symbol);
      const weight = pos ? Number(state.value(symbol, pos.qty)) / equity : 0;
      const target = want.get(symbol) ?? 0;
      if (target - weight <= band) continue;
      let spend = BigInt(Math.floor((target - weight) * equity));
      const room = state.weightRoom(symbol);
      if (spend > room) spend = room;
      if (spend > cashLeft) spend = cashLeft;
      if (spend < BigInt(Math.ceil(minNotional * 2))) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: CFG.slipBps });
      cashLeft -= spend;
      const s = book.get(symbol);
      if (s && s.closes.length > 0) s.peak = Math.max(s.peak, s.closes[s.closes.length - 1]!);
    }

    sent += orders.length;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
