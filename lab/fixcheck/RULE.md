# Does the fix (terminal host B) also hold on Bun and on macOS?

Written before any measured job. Hosts A (main), B (without read gathering, the fix) and D (without both changes) are those of `lab/cause/RULE.md`.

- **Bun:** the Bun server of main `7ed1b2694ea` with A, B and D, on Linux. 4 jobs on arm64 and 4 on x64, 10 rounds each. Rows: typing and Ctrl+C beside a flood, quiet typing, 50 MB of output, and in rounds 0, 3, 6 and 9 200 terminals with 10 flooding (`many`).
- **macOS:** the Node server of the same commit with A and B on arm64 (`macos-15`). 4 jobs, 15 rounds each. Rows: typing and Ctrl+C beside a flood, quiet typing. macOS runners are noisy and cannot pin cores, so this is a coarse check.

Per job, medians are paired by round and the median is taken; p95 is over all of a job's keys. Then the mean over the 4 jobs with a 95% t interval (3.182). Each platform is judged by itself.

- **B is worse than A** on a row when the interval of B - A is wholly above 0 and its mean is at least 0.3 ms (quiet typing p50), 1 ms (typing and Ctrl+C p50 beside a flood), 3 ms (`many` p95) or 2% (50 MB). Any such row is reported at once.
- **The fix holds** when typing p50 beside a flood has B - A wholly below 0 and no row is worse.
- **Not shown:** anything else. That is not a finding against the fix.

A failed round makes that platform **no answer**. A one-round trial per platform comes first; its times are never printed or kept. No second attempt after that.
