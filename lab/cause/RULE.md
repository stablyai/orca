# Which change slowed typing beside a flood?

Written before any measured job. The targeted check (run 52106899201) found that main got slower between Study 2's commit `9bb20dbc2fe` and `7a85a625d2d`: with another terminal flooding, typing p50 rose 3.8 ms on Node and Ctrl+C p50 rose 4.2 ms, on arm64. The suspect is #86051's change to `native/orca-terminal-host`, the only commit that touched that folder.

## What runs

One server for all, Node, built from main `7ed1b2694ea2fe39ace251d944b7123b4dc4fe5d`. Only the terminal host differs, chosen with `ORCA_TERMINAL_HOST_BIN`:

| Name | Terminal host                                       |
| ---- | --------------------------------------------------- |
| A    | as on main                                          |
| B    | without gathering reads (so: writer lock only)      |
| C    | without the single-writer lock (so: gathering only) |
| D    | without both; the same source as before #86051      |

`nodeOld` is the whole Node server of `9bb20dbc2fe` with its own host. It shows, in the same rounds, how large the slowdown is. `bunA` and `bunD` are the Bun server of the same main commit with hosts A and D. The harness reads the hash of the host program that is really running for each server in each round, and stops if it is not the expected one or if two of the four are equal.

## Size

4 jobs on arm64 and 4 on x64, 10 rounds each, all servers in random order in every round. One number per job and row, mean over the 4 jobs, 95% t interval (3.182). From the last run's data, this gives about ±1.0 ms for typing p50, ±1.7 for Ctrl+C p50, ±2.3 for typing p95 and ±4.5 for Ctrl+C p95. The two p50 rows decide. The p95 rows are reported and cannot overrule them.

## Is the slowdown there? (each processor by itself)

Total T = A - nodeOld. The slowdown is there when typing p50's interval is above 0 and its mean is at least 2 ms. On arm64, if it is not there: **no answer**. On x64, if it is not there: "x64 is not affected in this setup", and the rows below are only reported.

## Is it the terminal host?

- **Yes:** for typing p50, A - D is above 0 with its whole interval, and its mean is at least half of T. The same for Ctrl+C p50 makes it a full yes; if Ctrl+C disagrees, the yes is for typing only.
- **Neither change:** the upper end of A - D is below half of T, for typing p50. The next suspect is then another change between the two commits.
- **Undecided:** anything else.

If yes, which of the two:

- **Gathering:** both A - B and C - D are above 0 with their whole intervals, and A - B is at least half of A - D.
- **Writer lock:** the same with A - C and B - D.
- **Both together:** neither or both fulfil it. Then only removing both is shown to help.

## What a fix must keep

#86051 was made for many terminals: 200, of which 10 flood. Measured in two ways, the echo of a key typed in a quiet terminal:

- `raw200`: a small client talks to the terminal host directly. Every round.
- `many`: through the whole Node server. Rounds 0, 3, 6 and 9.

The gain is there when D - A in p95 is above 0 with its whole interval. A single change keeps the gain when its own p95 is not above A's by more than a tenth of the gain. #86051's own harness is not in the repository, so its 85 and 18 ms need not come back; if neither way shows a gain, that is said, and no fix is judged on it.

Also reported, without a rule: quiet typing, 50 MB of output, processor time of the host, the daemon and the server, and `raw1` (one flood, one quiet terminal, directly at the host).

A failed round or a failed operation makes that processor **no answer**. No second attempt and no extra jobs.
