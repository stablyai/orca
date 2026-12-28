# Rule for the before/after run of the fix (PR #90396)

Written on 28 December 2026, before the run.

## What the cause run showed (52360577731, rule in RULE.md)

110 complete rounds. Failed rounds: `plain` 9, `helper` 0 (p = 0.0016), `threads` 20, `noreuse` 1 (p = 0.009). Median check: 2,336, 17, 2,520 and 2,231 ms.

- **Point 1 of that rule holds in its first two parts, not in the third as written.** The first two: the check is fast with the helper and slow without, and the helper has fewer failures. The third expected reads that wait in the server's threads until their limit. No read did. The logs show another path to the same end: the first reads are refused at once because the helper is missing, each refusal doubles the time for which the built-in reader is not used, and until then every read needs a turn at `/bin/ps`, which comes too late. With two refusals 0 of 299 rounds failed, with four 30 of 31.
- **Point 2 is refuted**: more threads do not help.
- **Point 3 holds**: without the reuse of the version answer fewer rounds fail.

That rule said a fix is prepared only if point 1 holds. The fix was prepared anyway, because the logs prove the reason directly, although it is not the one written down. This is the change, made openly; the two and four refusals were counted after the results were seen. So the run below tests them again as a prediction.

## Run

`before` is `6bedc875a29` (main), `after` is `6e424de1b99` (the PR, one commit on it). Both are built the same way, with the same log lines. Each runs twice, so four servers in random order in each round. Two Apple and two Intel Macs, macOS 15, 120 minutes each, five chats right after each other, half of the rounds under load.

## Reading, once, when all jobs have ended; each chip apart

A round counts if all four servers ran in it. A chip needs at least 60.

**Passed** if all of these hold:

1. No failed start on `after`, in either copy.
2. The median check is below 0.5 s on `after` and above 1.5 s on `before`.
3. No refused read ("binary not found") on `after`.
4. The median time until all five chats have answered is not longer on `after` than on `before`.
5. No `orca-process-query` process is left after a round's servers have ended.
6. `before` fails in at least 5 server rounds, and `after` in fewer (Fisher's exact test, one-sided, p < 0.01).

If only 6 is missing because `before` fails in fewer than 5, the chip is "no failure on either side to compare": the check is faster there, but it is not shown that the fix prevents failures. If any of 1 to 5 fails, the fix has not passed on that chip, and every such case is named.

**Prediction for the cause**, both chips: on `before`, at least 90% of rounds with four or more refused first reads fail, and at most 2% of those with fewer.

A job is repeated, once, only if its Mac was lost and left no results.

## Not covered

A real agent, signed builds, macOS 26 and 27, more than five chats, a real user's profile.
