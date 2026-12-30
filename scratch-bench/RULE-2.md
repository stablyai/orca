# Rule for the second counted run, fixed before it starts

Run 1 (52690868552, head 836e8a15864) stands as UNANSWERED on both chips. RULE.md still holds except where this file is stricter or repairs the method.

**What was wrong.** In run 1 `main` started 1.7% slower than its own byte-identical copy in the warm rows, in every position, after every predecessor, in every third of the run, on all 8 machines. After the page cache was dropped (work rounds of the same run) the copy agreed: +0.08% x64, -0.22% arm64. The state of the cached file pages, set when the compiler or `cp` wrote each file, lasted the whole warm part.

**Repair.**

- All builds are placed by the same `cp`.
- Before each block of 10 rounds in the warm, work and command parts, the page cache is dropped and every build is started once, uncounted, in rotating order. Cold starts drop it before every start, as before.
- Intervals resample whole blocks within each machine, not single rounds, because rounds in a block share one cache state. This usually widens them.

**Calibration first**, 2 machines per chip. Four copies of main under the repaired method, 100 warm rounds: every copy's interval against the first must lie within plus and minus 1%. If not, the counted run does not start. The old method is repeated beside it (compiler-written file against a `cp`, 40 rounds) to see whether the bias returns; information only. So are the command times of main, run 1's list and the new list.

**Counted run.** Builds: `main` (main's list), `main2` (copy), `fresh` (this PR's new list, which also records the client commands). The head is new, so every row is measured again, on 4 machines per chip: 150 warm, 60 cold, 80 work, 40 command rounds.

All rows and limits of RULE.md, plus two rows:

| Added row                                                                                   | Limit |
| ------------------------------------------------------------------------------------------- | ----- |
| Quick commands outside the recording: "other commands" without `diagnostics memory`, summed | +1%   |
| All 14 quick commands, calls 2 to 6 against one server, summed                              | +1%   |

`main2` must stay within plus and minus the row's limit (1% for total memory). Missing or failed samples: NO RESULT. UNANSWERED is not a pass. A real slowdown within a limit goes to the lead. The one extra run for UNANSWERED rows stays available.
