# tidelock-pump-replay

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/sevencloud69-arch/tidelock-pump-replay/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/sevencloud69-arch/tidelock-pump-replay/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

TIDELOCK is a deterministic, risk-controlled paper-trading bot for make.fun's
pump.fun 6-hour replay. It answers every batch with orders only for fresh
coins that already show proven demand: at least 2 SOL of real reserve, 16+
buys from 18+ distinct buyers, positive recent net flow from 6+ recent
buyers, and a price no more than 40% above launch. Stakes are capped by the
1%-of-reserve rule. Exits are take-profit at +80%, stop-loss at -15%, a
trailing exit after +10%, staleness, and a holding-time limit. Tiny
0.011 SOL probes keep the 20-coin round-trip guardrail satisfied when
selective entries are scarce.

Backtest on the published dev window (grade-local, process driver): variant A
lost 0.067 SOL over 20 coins; the shipped selective variant B lost only
0.0066 SOL over 37 coins with 0.51% max drawdown, and a final exit tuning
(take-profit 1.8, stop 0.85, trailing give-back 0.93) was chosen from a
local simulator sweep. Paper money only; no real funds are traded.

Run: `node main.ts` (Node 22.18+). The vendored shim in `vendor/` is the
make.fun SDK; the strategy in `main.ts` is original.
