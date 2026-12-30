# Was any earlier result for #89382 empty? No.

Checked on 2026-12-30, after run 52601765103 had measured nothing and was still called complete. Looked at in every file: each pass has the full set of rows, no pass is empty, every value the judge reads is a number, and above 0. The verdicts were not calculated again.

| Result                                     | Run                                                | Found                                                                                                                           |
| ------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| First stage, terminal                      | 52475677712                                        | 32 of 32 jobs: 20 rows for Bun, Node and nodeFast, 14 for the desktop, 84 memory readings per job; 102 judged rows per platform |
| First stage, servers                       | 52475677746                                        | 16 of 16 jobs, all 5 measurements for all 6 servers in every round                                                              |
| First stage, window                        | 52492297965                                        | 16 of 16 jobs, 144 of 144 window runs                                                                                           |
| Second stage, servers                      | 52601764927                                        | 16 of 16 jobs, as above                                                                                                         |
| Traced run                                 | 52601812368                                        | 24 of 24 jobs, 14 rows, collections in every start                                                                              |
| Which file slows links, and its candidates | 52446909780, 52453725914, 52462335272, 52467409634 | 32 of 32 files, exactly the rows each run asked for                                                                             |
| Moved collections (the desktop)            | 52475341834                                        | 4 of 4 files, 13 rows                                                                                                           |
| Node costs                                 | 52612086486                                        | 12 of 12 files, all 20 rows                                                                                                     |
| Candidate ce605a1d24c                      | 52635262854                                        | 6 of 6 files, all 20 rows; the measured `BufferLine.ts` is byte for byte the one of ce605a1d24c, its only change to 028ed5d5352 |

- On Windows many processor times are 0, because that clock only moves about every 16 ms. The rule uses elapsed time there, and no elapsed time is 0. Anyone reading the diagnosis runs has to do the same.
- The candidate's run is full but small, and no committed rule judged it: Node 7 and 8 starts per build on two Linux x64 machines, 18 on one Mac, 19 on one Windows machine; Bun 76 on one x64 and 57 on one arm64 machine. A diagnosis, not a verdict.
- Runs of the older head e7716683701 (52392974989 and others) were not checked, since no number of it counts.

## The unanswered row: Bun, memory of the idle server, Linux x64

Second stage: PR -2.50% [-4.50, -0.50], limit +3%, copy of main +1.40% and too noisy: NO ANSWER. The first stage said "better" (-2.92%), but the second alone decides.

What the committed rule says (`RULE.md`, taken over by `RULE-NEXT.md`): such a row is "listed as unanswered, never as passed", and there is no third stage. So it is not passed, it is not a regression, and it can't be measured again. `judge.py` therefore ends x64 with NOT PASSED.

**What the rule does not say: whether an unanswered row stops the merge.** `MERGE-DESKTOP.md` covers the desktop's speed rows only. The draft for a next head would stop it for a memory row, but it is not in force. This is open for the coordinator.
