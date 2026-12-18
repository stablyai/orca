# Monitor Linux port discovery

The native lookup is opt-in. By default, Orca uses its existing port worker and sends no event for this operation.

Open the [Orca Rust sidecar workers dashboard](https://us.posthog.com/project/406068/dashboard/2525135) after release. The four tiles cover the last 14 days. Look for `socket-holders` on Linux.

## Read the dashboard

1. Start with **Worker sessions by platform** to confirm coverage. A disabled-only session never entered the rollout.
2. Check **Daily share of worker sessions with faults** for changes after release. A session counts on its first observation in the window.
3. Compare **Worker reliability by build** for adjacent versions on the same channel and architecture. Check the number of eligible sessions before interpreting small percentages.
4. Use **Worker fallback reasons by build** to identify the cause. Both build tables show up to 100 rows.

The denominator is desktop sessions with at least one outcome other than `disabled` for this operation. A session can have both a valid reply and a fallback, so percentages can add up to more than 100%. A session with multiple faults counts once in the fault percentage and once under each observed reason.

## Diagnose an outcome

Linux can launch a one-shot helper for ordinary socket discovery when the existing process worker is already running. Stop and allow-list checks always read the descriptor links directly. They bypass this optimization and send no event.

| Outcome       | What to check                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`       | The helper returned a valid listing. Check owner accuracy separately.                                                                     |
| `disabled`    | Check the launch environment.                                                                                                             |
| `unavailable` | Check for a cold process worker, missing binary or no readable socket descriptors.                                                        |
| `capacity`    | Check the 4,096 inode or holder limits, 64 KiB input limit, or contention. At most three callers can wait up to 250 ms for a native slot. |
| `failure`     | Check process startup, an older binary, pipe errors, truncated output or unexpected exits.                                                |
| `timeout`     | Check discovery and scan latency under the same workload. The native attempt gets 1.2 seconds plus process cleanup time.                  |
| `invalid`     | Check the response format, inode membership and socket counts.                                                                            |

The dashboard groups `failure`, `timeout` and `invalid` as faults. After a fault, that process skips further native attempts until restart. Fallback includes faults, `unavailable` and `capacity`. Check the existing port worker and exact walk separately to confirm recovery. A fallback event alone cannot tell you whether a scan failed.

## Reproduce and roll back

Set `ORCA_RUST_WORKERS=socket-holders` in the Linux host launch environment and fully restart Orca. Both `1` and a comma-separated list containing `socket-holders` also enable the helper. A failed helper can delay the first refresh before fallback. A stalled OS spawn can delay other commands on the shared process worker.

To restore the existing port worker, remove the variable or set `ORCA_RUST_WORKERS=0` and restart. The filesystem watcher is independent.

Compare the same Linux build with a seeded profile and a known listening process. Verify ownership on cold and warm scans, then close the listener and refresh. Compare latency and whole-process-tree memory before and after the idle port worker retires.

## Coverage and privacy

Desktop main sends `rust_sidecar_worker` through the existing telemetry client at most once per accepted `operation` and `outcome` pair per session. The two fields have fixed values. The event adds no paths, PIDs, port numbers, command arguments, file contents or error text.

The dashboard covers consenting users on official builds. It excludes standalone `orcad`, observations before initialization, disabled telemetry and events dropped by normal budgets. An empty tile can mean no eligible observations. Use local benchmarks to measure memory and latency.
