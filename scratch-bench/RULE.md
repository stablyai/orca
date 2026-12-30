# Rule for the orcad layout list, fixed before the counted run

Four builds of one commit, differing only in the list: `main` (main's list), `main2` (a copy of `main`), `fresh` (this PR's list), `old` (the PR's previous list, 1,873 commits older).
Order rotates every round on one machine. Differences are paired per round against `main`, as a 20% trimmed mean, with a 95% bootstrap interval that resamples rounds within each machine. Percentages are of `main`'s trimmed mean.

`fresh` passes a platform only if every row passes:

| Row                                                                            | Pass when the interval's upper end is at most |
| ------------------------------------------------------------------------------ | --------------------------------------------- |
| Ready time, warm                                                               | +1.5%                                         |
| Ready time, cold (page cache dropped)                                          | +2%                                           |
| Private memory after boot, after the recorded commands, at the end             | +1% each                                      |
| CPU from start to end, server + daemon + terminal host                         | +2%                                           |
| Recorded commands, summed                                                      | +2%                                           |
| Commands outside the recording, summed                                         | +2%                                           |
| Program size (exact)                                                           | +0.1%                                         |
| Total memory (PSS; resident on Mac) after boot and after the recorded commands | -10%                                          |
| Total memory at the end, after commands outside the recording                  | below 0                                       |

- Upper end over the limit but lower end at or under it: UNANSWERED, not a pass. Lower end over the limit: FAIL.
- A row that passes but whose lower end is above 0 is reported as "slower, within limit", and the lead decides.
- `main2` must stay within plus and minus the same limits (1% for total memory). A row where it doesn't is UNANSWERED.
- Every planned sample must exist and be ok, on every planned machine. Anything missing or failed: NO RESULT for the platform. No sample is removed as an outlier.
- One extra run is allowed, only for UNANSWERED rows, with its size stated before; both runs are then pooled. Limits never change.
- `old` is judged the same way for information only. It answers how a stale list behaves.

Planned: Linux x64 and arm64, 4 machines each: 150 warm, 60 cold, 60 work rounds per machine. Apple silicon and Intel Mac, 2 machines each: 120 warm, 50 cold, 40 work rounds.
