# Rule for the cause of the failed chat starts on Mac hosts

Written on 28 December 2026, before the run. The comparison before it (run 52336988807) had no written rule of its own; it was read once, after both jobs had ended: v1.4.325 failed in 27 of 242 server rounds, v1.4.324 in 1 of 242.

Known: every chat on a standalone Mac server is started by the server itself. Every failure was the 9 second ownership check, and the process it could not read was the agent's launcher, its watcher, or both, never the server. The check normally takes about 2.1 to 2.9 seconds on both versions, just above the 2 second limit of one process read. The Node server has no `orca-process-query`; the Bun server has.

## Question

Why does one process read take 2 seconds, and what makes v1.4.325 pass 9?

- **Reader**: without the helper, reads run on the server's own four worker threads and wait there; the read then falls back to `/bin/ps`, which is limited to a burst of four and one a second.
- **Trigger**: #85760 reuses the version answer, so five chats start their checks closer together and need `/bin/ps` at the same moment.

## Run

One build of v1.4.325 with log lines for every read. Two Apple Macs (macOS 15), 120 minutes each, five chats right after each other, half of the rounds under load. Four servers in random order in each round, one thing changed in each:

- `plain`: nothing
- `helper`: `ORCA_DARWIN_PROCESS_QUERY_BIN` names the helper built from the same tag
- `threads`: `UV_THREADPOOL_SIZE=16`
- `noreuse`: the version answer is not reused, as before #85760

Three first rounds on each Mac take a thread sample of the server. They do not count, because sampling slows it.

## Reading, once, when both jobs have ended

Failed rounds are compared with Fisher's exact test, one-sided, both Macs together. Rounds count only if all four servers ran in them. At least 60 are needed, and at least 5 failures on `plain`; otherwise the answer is "not answered".

1. **Reader proven** if `helper` has a median check below 0.5 s while `plain` is above 1.5 s, `helper` has fewer failed rounds (p < 0.01), and in the failed starts the log shows the read waiting to its limit and then the `/bin/ps` turn missing or too late. If only the first two hold, the helper is a proven remedy but the reason stays inferred.
2. **Threads busy proven** if `threads` also brings the median check below 0.5 s. The thread samples may name what holds them; without that, it is not known.
3. **Trigger proven** if `noreuse` has fewer failed rounds than `plain` (p < 0.05). Otherwise the change in v1.4.325 is not explained.

## After it

Only if 1 holds is a fix prepared: pack the helper into the Mac Node server. The checks and their limits stay as they are. Its before/after run on Apple and Intel gets its own rule, committed first.
