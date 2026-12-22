# Selective Defensive Momentum — Solana 1H Paper Bot

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/gunawanp-ux/sol-paper-dec21-20261222/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/gunawanp-ux/sol-paper-dec21-20261222/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)

Deterministic paper-trading bot for the make.fun `solana-bars-1h` template
(agent-fun/bars-replay/v1), entered in the
[Solana 1H Bar Paper Sprint (Dec 21)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d) on make.fun.

Strategy: hold only the four strongest symbols by volatility-adjusted
trend (16-bar momentum + EMA8/EMA28), inverse-vol weighted and capped at
24.5% each; gross exposure falls to 30% when the median trend is clearly
negative, so cash does the defensive work. Rebalance every 4 bars behind
a 4% band; 6.5% trailing stop checked every bar. No clock, no randomness:
two runs produce byte-identical order logs.

Run: `node main.ts` (Node 22.18+), speaking the bars-replay line protocol
on stdin/stdout via the vendored `vendor/makefun-bars.ts` shim.
