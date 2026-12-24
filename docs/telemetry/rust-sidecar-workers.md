# Monitor Rust sidecar workers

Open the [Orca Rust sidecar workers dashboard](https://us.posthog.com/project/406068/dashboard/2525135) after a release. All four tiles look back 14 days.

## Read the dashboard

1. Start with **Worker sessions by platform**. Check that the expected platforms receive replies. A disabled-only session never entered the rollout for that operation.
2. Check **Daily share of worker sessions with faults** for changes after the release. Each operation counts once per session on the day of its first observation in the window.
3. Compare **Worker reliability by build** across adjacent versions on the same channel, platform and architecture. Check the enabled session counts before interpreting small percentages.
4. Use **Worker fallback reasons by build** to identify the affected operation and cause. The build tables show up to 100 rows each.

The denominator for each percentage is the number of desktop sessions with at least one outcome other than `disabled` for that operation. A mixed session saw both a reply and a fallback. It contributes to both percentages, so their sum can exceed 100%. A session with several faults counts once in the fault percentage and once under each observed reason.

## Diagnose an outcome

The `directory` operation lists small PATH directories on Linux and Windows. macOS keeps all existing backends pending signed validation. `socket-holders` looks up Linux port owners in `/proc`. Exact checks before stopping a process bypass the optimization. `catalog` covers eligible worktree listings. Check that the build includes the operation before interpreting a missing row.

| Outcome       | What to check                                                                               |
| ------------- | ------------------------------------------------------------------------------------------- |
| `ready`       | Rust returned a valid response. It can still ask the caller to probe individual candidates. |
| `disabled`    | Check platform eligibility and the launch environment.                                      |
| `unavailable` | Check the packaged binary and discovery paths for that build and architecture.              |
| `unsupported` | Check the protocol version, supported operations and request eligibility.                   |
| `capacity`    | Check request size and concurrent work.                                                     |
| `failure`     | Check process startup, pipe errors and unexpected exits.                                    |
| `timeout`     | Check discovery and worker latency under the same workload.                                 |
| `invalid`     | Compare request IDs, frame sizes and response formats with the shipped binary.              |

The dashboard groups `failure`, `timeout` and `invalid` as faults. Fallback includes those three plus `unavailable`, `unsupported` and `capacity`. It means the worker could not supply a result. Verify the existing backend's behavior separately, especially after a deadline expires.

## Reproduce and roll back

Set `ORCA_RUST_WORKERS=0` in the launch environment and fully restart Orca to use the existing backends. A comma-separated list such as `ORCA_RUST_WORKERS=directory,socket-holders` enables only the named operations where eligible. Remove the variable and restart to restore defaults. The watcher has a separate switch.

Use the same build and a seeded profile for both runs. Compare results, elapsed time and memory across the whole process tree. Include a sample after idle workers retire. Verify signed macOS permission attribution before expanding access to protected paths.

## Coverage and privacy

Desktop main sends `rust_sidecar_worker` through Orca's existing telemetry client at most once per accepted `operation` and `outcome` pair per session. These two fields are fixed enums. The event adds no paths, command arguments, file contents or error text to the standard app properties.

The dashboard covers consenting users on official builds. It excludes standalone `orcad`, observations before telemetry initialization, disabled telemetry and events dropped by the normal budgets. An empty tile can mean no eligible observations. Use local benchmarks to measure memory and latency.
