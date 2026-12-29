# The next head of #89382

Written before that head exists. `RULE.md` applies with every row, every limit and its second stage; only the numbers of starts and of window jobs below differ. This page only adds what follows. The two commits are filled in, in their own commit, before anything is built:

- `fix` = `028ed5d535217ecd02554746c7445efb9042270c`
- `base` = `936d16c9b179710a104ad5d117e773a95efef05b`, the main it contains (unchanged)

## What came before

Head `e7716683701` **failed** the first stage (runs 52392974989, 52392974913, 52392974921; `result/FIRST-STAGE.md`): 82 rows of the terminal alone were worse, among them two memory rows on Bun with the same number in every job. It got no second stage. The new head is judged only on its own run. No number of the failed head is joined with it, and a row that was fine then gets no credit now.

One full run: all rows of A, B and C. The second stage of `RULE.md` follows for the rows that do not pass, once. A further head would need a new page like this one.

## A, the terminal alone: more starts per job

A program starts at one of two speeds and keeps it until it ends, also in identical copies of main. On Linux x64 a desktop start is more than 15% slower in 4–33% of the cases for logs and in 20–58% for full-screen apps. What averages this out is the number of starts, not longer runs. A round is one new start per build.

From the starts of `base` and `same` only (run 52392974989, no number of a PR), drawn again at random for whole runs of 8 jobs: how often would identical copies give NO ANSWER on Linux x64?

| Desktop row       | 30 starts | 60  | 120 |
| ----------------- | --------- | --- | --- |
| logs              | 1%        | 0%  | 0%  |
| full-screen apps  | 13%       | 1%  | 0%  |
| resize            | 69%       | 25% | 1%  |
| opening terminals | 68%       | 15% | 3%  |

So per job and build (`rounds.json`): desktop 120 starts on Linux (was 30), 72 on Windows (36), 80 on macOS (40); Bun and Node as shipped 60 on Linux (30). The rest stays. With 8 jobs that is 960 starts of the desktop's terminal per build on each Linux platform. The second stage uses the same numbers, and 60 instead of 30 for the switched-off fast path on Linux; this replaces its "up to 60".

Wide characters on Node differ by far more between starts (control up to 16% off). More starts won't cure that within a job's time limit; those rows may end as NO ANSWER and are then listed as unanswered.

Rows of the switched-off Node fast path (`nodeFast`) are judged by the same rule and listed separately, because no user runs them. The verdict is given for the other rows and for these on their own.

## B, the packed servers: one odd copy

On x64, a copy of main held about 120 MB more than the other in 17 of 20 rounds of one job, and four rows had no answer. More jobs would not cure that: with one such copy in the run it would take about 37 of them. The cause was the harness. It killed the servers 1.5 s after asking them to end, so Node sometimes had not saved its compile cache, and the next start compiled everything again. All 48 Node copies were high in round 0, before any cache existed, and each came down once it was saved.

Now a server may take up to 60 s to end by itself. One round before the counted ones fills the caches. A Node server that starts a counted round without a saved cache stops the job, and a stopped job is void: it is repeated once, whole, on a new machine. 8 jobs of 20 rounds each stay. This holds only if the trial with two copies of main shows it (below).

## C, the window: one odd start

In one of 8 pairs the process that holds the terminals had 42 instead of 26 MB from its start on, all others had 26. That alone left two rows unanswered. 16 jobs instead of 8 (8 x64, 8 arm64, start orders 1 to 8): one such start leaves the bound at 2.8 MB, two at 4.4 MB, under the limit of 5. If it comes from the change and happens more often, the row fails, as it should.

## Trial before it

Two copies of main only, no number of the new head.

## Trial with two copies of main

Run 52440637348, 3 x64 and 3 ARM jobs: every counted start had its saved compile cache (20.9 MB), no server was killed. The Node server used 311–330 MB in all 60 counted readings, and 438–448 MB in all 12 uncounted first readings. The Bun server used 232–249 MB. No copy stayed high.
