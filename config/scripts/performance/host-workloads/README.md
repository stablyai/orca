# Local command scheduling experiment

Use a single batch to compare worker limits across bots on the execution host.
This is an opt-in performance tool. It does not change Orca settings, shell
startup files, agent launches, or how another invocation runs.

The queue adapts the SQLite job table, FIFO order, lease tokens and atomic
admission from [Vyacheslav Scherbinin (@gentslava), Orca #62611](https://github.com/stablyai/orca/pull/62611)
at [259fc92](https://github.com/stablyai/orca/commit/259fc92e29bf6a13611fff02f5815c15b5bcbaa2)
under the repository MIT license. It keeps only the fields needed for one
in-memory batch. The scheduler adds pressure feedback and bounded foreground
priority to that queue.

## Run on macOS

Use the repository Node version. Supply your own trusted JSON file of independent
commands. Each bot has a stable name across its workspaces. Working directories
are relative to the caller. For example, from a folder containing a Makefile
with independent targets, save the following as `jobs.json` outside the repo.

```json
[
  { "id": "compile", "bot": "one", "kind": "build", "argv": ["make", "build"] },
  { "id": "unit", "bot": "two", "kind": "test", "argv": ["make", "test"] },
  { "id": "version", "bot": "user", "kind": "read", "foreground": true, "argv": ["node", "-v"] }
]
```

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 90 node /path/to/batch.mjs adaptive jobs.json
```

Use a process-group timeout on the execution host. Each stdout line gives a job
ID, bot, wait and execution time in milliseconds, assigned worker limit (if
managed), and the last 8192 characters of stdout. Pressure samples go to stderr.
Only run reviewed inputs. Commands execute with your permissions and the
caller supplies the class and foreground flag. Output may contain sensitive data.

- `fifo` uses a single slot and a static cap of two workers (one below 12 GiB).
  It pauses on macOS memory warnings or unavailable memory and disk readings.
- `adaptive` uses the same slot. Three consecutive samples of at least 85% CPU
  or increasing swap-outs lower the cap to one. A memory warning or missing
  telemetry lowers it immediately. Critical pressure freezes admission until
  20 seconds of normal VM pressure without swap-outs. After 30 seconds below 65%
  CPU without swap-outs or warnings, the cap returns to two. Samples are about
  two seconds apart. Both modes respect known low memory and disk reserves.
- `off` skips sampling and scheduling. The CLI accepts at most one heavy job in
  this mode. Omit the experiment entirely to leave normal launches unchanged.

Build, test and pack jobs share the slot. Read, write, light and model jobs skip
it. The scheduler alternates foreground and background when both are waiting,
favors the least recently served bot within each group, and gives the oldest
job precedence after 30 seconds. Unsafe waits fail after 60 seconds. The API
accepts an AbortSignal per submission. Cancellation removes waiting jobs and
drains active tools before releasing their leases. A failed tool aborts the batch.

Worker limits apply at launch to make, cargo, cmake and jest defaults. Explicit
overrides, internal threads and detached children can escape these limits.
Avoid background commands and dependencies between jobs. This experiment has
no crash recovery or cross-process coordination. Run a separate batch on each
remote host. There is no desktop or mobile integration. Only macOS has full
telemetry. CPU and paging are control inputs and cannot measure energy savings.
