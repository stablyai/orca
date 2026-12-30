# Decision: an unanswered row blocks the merge of 028ed5d5352

By the coordinator, recorded 2026-12-30 02:54 UTC, before any job of run 52666082423 (second stage of the terminal rows) was read. `RULE.md` and `RULE-NEXT.md` don't say what an unanswered row does to the merge; this does, for the current head and for all of its rows.

- An unanswered row (NO ANSWER or NOT SHOWN after the second stage) blocks the merge.
- It is not a regression and not a pass. It is listed as unanswered.
- No exception for a row whose numbers look good. No third stage.

Known when it was made: the servers' second stage, with one unanswered row on x64 (Bun, memory of the idle server), and a real loss on `snapshot linkrow` (Node, macOS), which already makes a new head necessary. So the verdict's purpose is to show what the new head has to fix and which rows need a quieter measurement.

Rows of the switched-off Node fast path are still listed on their own, as `RULE-NEXT.md` says.

## How much more an unanswered row would need

Method fixed before the terminal rows are judged; `size.py` calculates it. It is for sizing the next rule and changes no verdict.

- From the second stage's numbers, the spread of a row is split into starts of the program (or rounds, for the servers) and machines.
- NO ANSWER: only the two copies of main are used. How many machines at today's starts, or how many starts on 8 machines, until an identical copy gets an answer in 9 of 10 runs?
- NOT SHOWN: the same for the PR's upper bound, taking its measured difference as the true one. If that difference is at the limit or above, more measuring doesn't help.
- Eight machines give a rough spread only, so read the numbers as an order of size. "Not by starts" means the machines alone differ too much.

For the servers a start is a round.
