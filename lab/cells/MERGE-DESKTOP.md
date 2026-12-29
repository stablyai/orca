# Desktop speed rows of #89382: when one over its limit doesn't block the merge

Written 2026-12-29 08:00 UTC, after run 52475677712 had started and before any of its results was read. At that time no measuring job had ended; the run held only the built programs. `RULE.md` and `RULE-NEXT.md` stay as they are and give every row's verdict. This page is the separate merge criterion of the coordinator, for the desktop's (`page`) speed rows only. Memory rows, the servers, the window, and all Bun and Node rows: the rule alone decides.

## Why

A pass over the desktop rows makes about three short garbage collections. Which row one lands in depends on how much was allocated before. #89382 allocates differently, so a collection can move from one row to another for good, and more starts don't average that out. The whole pass costs the same either way (run 52475341834, found by review-xterm).

## Point 1, on every platform

Processor time (Windows: elapsed) of all desktop rows of a pass, summed. One number per job as in `RULE.md`, all 8 jobs of the first stage. The upper end of the two-sided 95% interval against main must be below +2%. The copy of main must be within 2% on both sides by the rule's own bound, otherwise there is no answer and the point is not met.

## Point 2, for a row that ends as WORSE or NOT SHOWN

It doesn't block only if all of this holds on its platform:

1. Point 1 is met.
2. The row was slower in the first stage too, and with the PR more collections fall into it: the 95% interval over the jobs of the traced run is above 0.
3. Other rows of the same pass, not over their own limit, had fewer collections (interval below 0) and got faster in the first stage. Together they gained at least 75% of the milliseconds that all rows over the limit lost together. No gain is counted twice.

Otherwise it blocks. A row with NO ANSWER is neither excused nor blocked here; it is listed as unanswered, as the rule says.

The second stage measures the failed rows on their own, so collections have fewer rows to land in. It still decides the row's verdict; points 1 and 2 use the full passes of the first stage and of the traced run.

## The traced run

The run records the time of every row in every pass, so the sums are there. It does **not** record collections. Therefore one traced run, its size fixed here: the same programs, all desktop rows, `base`, `same` and `fix`, 8 jobs of 15 starts per build, 6 warm-up and 12 counted passes, on each platform that has a desktop speed row in the second stage. It starts together with the second stage and runs once; a job without a result may be repeated once. It gives collections and their time per row, never a speed verdict.

Collections between two rows are in no row's time. If the PR has more of that time than main in the traced run, it is added to the PR's sum in point 1.

Tried before on this Linux machine with two copies of main: it records every row and about 2.9 collections per pass. On Windows and macOS it is tried once with copies of main before it counts.

`desktop.py` applies this page.
