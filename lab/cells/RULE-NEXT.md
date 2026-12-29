# The next head of #89382

Written before that head exists. `RULE.md` applies unchanged, with every row, limit, round count and its second stage. This page only adds what follows. The two commits are filled in, in their own commit, before anything is built: `fix` = the new head, `base` = the main it contains.

## What came before

Head `e7716683701` **failed** the first stage (runs 52392974989, 52392974913, 52392974921; `result/FIRST-STAGE.md`): 82 rows of the terminal alone were worse, among them two memory rows on Bun with the same number in every job. It got no second stage. The new head is judged only on its own run. No number of the failed head is joined with it, and a row that was fine then gets no credit now.

One full run: all rows of A, B and C. The second stage of `RULE.md` follows for the rows that do not pass, once. A further head would need a new page like this one.

## B, the packed servers: one odd copy

On x64, a copy of main held about 120 MB more than the other in 17 of 20 rounds of one job, and four rows had no answer. More jobs would not cure that: with one such copy in the run it would take about 37 of them. The cause was the harness. It killed the servers 1.5 s after asking them to end, so Node sometimes had not saved its compile cache, and the next start compiled everything again. All 48 Node copies were high in round 0, before any cache existed, and each came down once it was saved.

Now a server may take up to 60 s to end by itself. One round before the counted ones fills the caches. A Node server that starts a counted round without a saved cache stops the job, and a stopped job is void: it is repeated once, whole, on a new machine. 8 jobs of 20 rounds each stay. This holds only if the trial with two copies of main shows it (below).

## C, the window: one odd start

In one of 8 pairs the process that holds the terminals had 42 instead of 26 MB from its start on, all others had 26. That alone left two rows unanswered. 16 jobs instead of 8 (8 x64, 8 arm64, start orders 1 to 8): one such start leaves the bound at 2.8 MB, two at 4.4 MB, under the limit of 5. If it comes from the change and happens more often, the row fails, as it should.

## Trial before it

Two copies of main only, no number of the new head.

## Trial with two copies of main

Run 52440637348, 3 x64 and 3 ARM jobs: every counted start had its saved compile cache (20.9 MB), no server was killed. The Node server used 311–330 MB in all 60 counted readings, and 438–448 MB in all 12 uncounted first readings. The Bun server used 232–249 MB. No copy stayed high.
