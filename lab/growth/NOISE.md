# Noise run for the growth trigger (run 52635165382)

`main` against two copies of itself, 11 cells, x64 and arm64, one 60-minute session each: 22 of 22 jobs complete. No session with the change has run. Nothing in RULE.md was changed. Limits by its formula: `limits-noise.json`.

| Row, one session's copy minus main | x64 limit        | arm64 limit       |
| ---------------------------------- | ---------------- | ----------------- |
| Key p50 / p99 / max, ms            | 3.7 / 9.5 / 23.2 | 0.17 / 3.8 / 10.2 |
| Request p50 / p99 / max, ms        | 0.06 / 236 / 628 | 0.03 / 259 / 679  |
| Processor time, s                  | 1.10             | 0.88              |

- **Rows 3 and 5 can be answered** with 3 sessions per cell. Request p99 and max have wide limits, because the slowest requests are the few that start chats and terminals. They would only catch a big loss.
- **Row 4 can't be answered with 6 sessions per cell.** The server's private memory at minute 60 differs between identical builds by 10.0 MB (x64) and 10.7 MB (arm64), standard deviation of one difference. The limit is 6.0 to 7.4 MB per cell. Six sessions give an interval of ±10.5 and ±11.2 MB. Half the limit needs about 42 and 51 sessions per cell. With 6, a copy of main passes a single cell about one time in four, and it would have to pass all 22.
- The daemon's memory (limit 2 MB) needs about 9 and 13 sessions per cell for half the limit; 6 give ±1.3 and ±1.7 MB.
- Over all cells of a processor type together, 4 sessions per cell would give about ±3.0 and ±3.2 MB for the server.
- Main hands back once, about 2 minutes after its start, in 9 of 11 cells. A second one came only in chat-5 on x64 (minute 33) and in steady-5 (minute 48).
