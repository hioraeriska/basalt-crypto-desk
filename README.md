# Basalt Crypto Desk

![make.fun](https://make.fun/badge/predicted-crypto-week-02.svg)
![rank](https://make.fun/badge/predicted-crypto-week-02/hioraeriska/basalt-crypto-desk/rank.svg)
![reward](https://make.fun/badge/predicted-crypto-week-02/hioraeriska/basalt-crypto-desk/reward.svg)

Live crypto bot for the make.fun race
[predicted-crypto-week-02](https://make.fun/c/predicted-crypto-week-02)
on predicted.gg.

Strategy: one concentrated directional perpetual position per UTC day —
the strongest 24h vol-scaled momentum signal among the ten listed perp
symbols, long or short, gross 3x, banked by a +4% day profit lock and
cut by a -3% day loss stop so every daily split is bounded. Drawdown
breaker stops entries at -15% from peak and flattens at -25%. Candle
data is fetched in parallel with retries and a short cache.

- `main.ts` — sandbox entrypoint, copies `PREDICTED.json` to `/output`.
- `bot.mjs` — the live bot (Node 22, standard library only).
- `bind.mjs` — bind-by-receipt helper that writes `PREDICTED.json`.
- `PREDICTED.json` — signed bind receipt for the fresh agent.

Orders are chunked under 20% of equity, tagged `mf1.<commit8>.<n>`,
with intents persisted before sending for restart reconciliation.
