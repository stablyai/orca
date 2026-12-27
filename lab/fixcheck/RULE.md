# Does the fix (terminal host B) also hold on Bun and on macOS?

Written before any measured job. Hosts A (main), B (without read gathering, the fix) and D (without both changes) are those of `lab/cause/RULE.md`.

- **Bun:** the Bun server of main `7ed1b2694ea` with A, B and D, on Linux. 4 jobs on arm64 and 4 on x64, 10 rounds each. Rows: typing and Ctrl+C beside a flood, quiet typing, 50 MB of output, and in rounds 0, 3, 6 and 9 200 terminals with 10 flooding (`many`).
- **macOS:** the Node server of the same commit with A and B on arm64 (`macos-15`). 4 jobs, 15 rounds each. Rows: typing and Ctrl+C beside a flood, quiet typing. macOS runners are noisy and cannot pin cores, so this is a coarse check.

Per job, medians are paired by round and the median is taken; p95 is over all of a job's keys. Then the mean over the 4 jobs with a 95% t interval (3.182). Each platform is judged by itself.

- **B is worse than A** on a row when the interval of B - A is wholly above 0 and its mean is at least 0.3 ms (quiet typing p50), 1 ms (typing and Ctrl+C p50 beside a flood), 3 ms (`many` p95) or 2% (50 MB). Any such row is reported at once.
- **The fix holds** when typing p50 beside a flood has B - A wholly below 0 and no row is worse.
- **Not shown:** anything else. That is not a finding against the fix.

A failed round makes that platform **no answer**. A one-round trial per platform comes first; its times are never printed or kept. No second attempt after that.

## Second part: does gathering on macOS (#87170) also hold on Intel and on Bun?

Written before any of its measured jobs. Host P is built from #87170 (`fbdbfcb0735`, gathers on macOS), B is main (does not gather). The server is that of main `7ed1b2694ea`.

- **Intel:** the Node server with B and P on `macos-15-intel`, 4 jobs of 15 rounds.
- **Bun on Apple silicon:** the Bun server with B and P on `macos-15`, 4 jobs of 15 rounds. Its terminal daemon runs on Bun too, unlike on Linux.

Rows, numbers, limits and the trial round are as above, with B in the place of A and P in the place of B: "P is worse than B" means gathering hurts there and is reported at once; "P helps" means typing p50 beside a flood is wholly below 0 and no row is worse.

### Order and merge condition for #87170

Added before any measured job of the second part, at the reviewer's request.

1. Intel, as above.
2. **Apple silicon, Node, a short confirmation:** #87170 is not byte for byte host A, so P is measured against B there too, 4 jobs of 8 rounds, same rows.
3. Bun on Apple silicon, as above. It does not decide about the merge.

#87170 may be merged as it is when Apple silicon says "P helps" and Intel does not say "P is worse than B". When Intel says "P is worse than B", the condition becomes Apple silicon only. "No answer" or "not shown" on Apple silicon means no merge.
