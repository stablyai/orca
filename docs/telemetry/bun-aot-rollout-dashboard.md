# PostHog Dashboard: Bun AOT Runtime Rollout (Experimental → 100%)

Use this dashboard to gate graduating the on-demand **Bun AOT runtime** (`experimentalBunAotRuntime`) from Experimental opt-in to 100% default-on across macOS, Linux, and Windows.

## Provision Automatically

```sh
POSTHOG_PERSONAL_API_KEY="phx_..." \
POSTHOG_PROJECT_ID="12345" \
node config/scripts/telemetry/create-bun-aot-posthog-dashboard.mjs
```

_(Optional: set `POSTHOG_HOST=https://eu.posthog.com` if your project is in EU Cloud; defaults to `https://us.posthog.com`.)_

---

## Tracked Events

| Event                       | Key Properties                                                                                                          | Emitted From                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `app_opened`                | `bun_aot_runtime_enabled: boolean`                                                                                      | `src/main/telemetry/client.ts`                    |
| `bun_aot_runtime_lifecycle` | `action`, `platform`, `arch`, `duration_ms?`, `bytes?`, `error_code?`, `daemon_app_version_match?`, `ended_by_restart?` | `src/main/bun-runtime/bun-aot-runtime-manager.ts` |
| `bun_aot_runtime_health`    | `runtime_mode` (`bun_aot` \| `electron_node`), `child_role`, `ready_ms?`, `rss_mb?`, `fallback_reason?`                 | Desktop helper spawners / startup                 |

---

## Dashboard Tiles & 100% Graduation Criteria

| #     | Tile                                               | Metric / HogQL                                                                                                                          | 100% Go / No-Go Threshold                                                  |
| ----- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **1** | **Opt-In & Boot Funnel**                           | `download_started` → `download_succeeded` → `boot_active` (broken down by `platform`, `arch`)                                           | ≥ 98% `download_succeeded` → `boot_active` conversion                      |
| **2** | **Download Reliability & Stall Escape-Hatch Rate** | Counts of `download_succeeded`, `download_stalled`, `download_cancelled`, `download_failed` + top `error_code`                          | `< 1.0%` failed; `< 2.0%` stalled                                          |
| **3** | **Helper Startup Latency (p50 / p95)**             | `quantile(0.50/0.95)(toFloat(properties.ready_ms))` on `bun_aot_runtime_health`, grouped by `runtime_mode`, `child_role`                | `bun_aot` p50 & p95 strictly faster than `electron_node`                   |
| **4** | **Resident Memory Savings (p50 / p95 RSS)**        | `quantile(0.50/0.95)(toFloat(properties.rss_mb))` on `bun_aot_runtime_health`, grouped by `runtime_mode`, `child_role`                  | `bun_aot` p50 & p95 strictly lower than `electron_node`                    |
| **5** | **Stability & Crash Parity**                       | `daemon_start_failed` + `bun_aot_runtime_lifecycle (action='boot_fallback')` per 1,000 `app_opened`, split by `bun_aot_runtime_enabled` | `bun_aot` crash/fallback rate ≤ `electron_node` baseline across all 3 OSes |

---

## Release health check

Apps after 1.4.321 add rows to `bun_aot_runtime_health`. `phase` says what a row is:

| `phase`       | Sent                                                                      | Fields                                                                               |
| ------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| absent        | A start or a failed start, as before                                      | `daemon_kind`, `helper_switch` (daemon and sidecar, good starts)                     |
| `adopted`     | Once per terminal daemon the app found already running                    | `uptime_bucket`, `daemon_app_version_match`                                          |
| `exited`      | A helper ended after a good start, up to 3 per helper and session         | `uptime_bucket`, `exit_code` or `exit_signal`                                        |
| `found_ended` | The last terminal daemon had ended before the app started                 | `daemon_app_version_match`; on macOS also `daemon_job`, `exit_code` or `exit_signal` |
| `busy`        | Once per terminal daemon runtime and session, after five bursts of output | `busy_reply_ms`, `busy_reply_max_ms`                                                 |
| `memory`      | Once per helper and session, after 30 minutes. macOS and Linux only       | `memory_mb`, `memory_metric` (PSS or footprint, RSS as a fallback)                   |

- `busy` is sent once per daemon runtime and session, after five bursts of heavy output (256 KB within 250 ms, at least 10 s apart). `busy_reply_ms` is the median and `busy_reply_max_ms` the slowest time the daemon took to answer an empty request then. Ctrl+C and typing wait about as long.
- `adopted`, `memory` and `busy` rows for Node are a 10% sample and carry `sample_rate`. Bun rows are never sampled.
- Quitting, idle stops and planned restarts are not `exited`. A scanner stopped for missing a request deadline is not either, even if it had to be killed, so the scanner's `exit_free_pct` below misses those. `SIGTERM` usually means Orca stopped a helper that no longer answered. The Electron backend reports a signal as `exit_code` 128 + n. A daemon this app did not start has neither field, except on macOS, see [How a macOS terminal daemon ended](#how-a-macos-terminal-daemon-ended).
- `daemon_kind = 'provider_relay'` still runs on Bun on Linux and Windows. Filter on `terminal` for the slow-output daemon.
- `daemon_build` says which Bun build a daemon row is about: `jit` is the one Macs download, `aot` is `orca-runtime`, which is fast only in builds that read the `*-daemon-v3` or later switches. Bun rows without it come from older, slow builds. A Node row carries it only when Node took over from that build.
- `helper_switch` is what the helper's own switch said: `on`, `killed`, `all_killed`, `breaker`, `opted_out`, `not_in_rollout` or `no_binary` (selected, but the file is missing, such as not downloaded yet). In builds with a `*-daemon-v3` or later switch, a terminal daemon row reports that switch if it was asked in this app session, and otherwise the older daemon switch, such as `macos-daemon` on macOS below 13.5. A good start reports the last answer that helper's switch gave in this app session, even if this launch did not ask it, such as a sidecar restarted on Node after Bun failed. It is absent when the switch was never asked, such as for people outside the Bun rollout, and on provider relay rows on Linux and Windows. Failed-start and fallback rows never carry it, whatever the switch said. `helper_switch_name` is the switch's key in the policy file, on the same rows, in builds after 1.4.325.
- `xterm_fast_path` is on Node terminal daemon rows only: whether xterm's fast path was on when the app started or found that daemon. An `adopted` daemon from another version may be too old to have it. Compare `true` with `false` within one version. A rollout percentage picks the same installs each time, so also compare them with their own earlier rows.

**Response during heavy output**

```sql
SELECT properties.platform AS platform, properties.app_version AS version,
  properties.runtime_mode AS runtime, properties.daemon_build AS build,
  uniq(distinct_id) AS installs,
  quantile(0.5)(toFloat(properties.busy_reply_ms)) AS p50,
  quantile(0.95)(toFloat(properties.busy_reply_ms)) AS p95,
  quantile(0.95)(toFloat(properties.busy_reply_max_ms)) AS slowest_p95
FROM events
WHERE event = 'bun_aot_runtime_health' AND properties.phase = 'busy' AND timestamp >= now() - INTERVAL 7 DAY
GROUP BY platform, version, runtime, build
ORDER BY platform, version DESC
```

**Failed starts**

```sql
SELECT version, platform, helper, daemon_kind,
  countIf(ok) AS bun_started,
  countIf(failed) AS bun_failed,
  round(100 * bun_failed / count(), 2) AS failed_pct,
  topKIf(3)(why, failed) AS reasons
FROM (
  SELECT distinct_id, properties.app_version AS version, properties.platform AS platform,
    properties.child_role AS helper, properties.daemon_kind AS daemon_kind,
    countIf(properties.runtime_mode = 'bun_aot' AND properties.ready_ms IS NOT NULL) > 0 AS ok,
    countIf(properties.fallback_reason IS NOT NULL AND (properties.runtime_mode = 'bun_aot' OR properties.enrollment IS NOT NULL)) > 0 AS failed,
    anyIf(toString(properties.fallback_reason), properties.fallback_reason IS NOT NULL) AS why
  FROM events
  WHERE event = 'bun_aot_runtime_health' AND timestamp >= now() - INTERVAL 3 DAY
  GROUP BY distinct_id, version, platform, helper, daemon_kind
  HAVING ok OR failed
)
GROUP BY version, platform, helper, daemon_kind
ORDER BY version DESC, platform, helper
```

**Exits after a good start.** Versions up to 1.4.321 never send `exited`, so they always show 100.

```sql
SELECT version, platform, helper, runtime,
  round(sum(weight)) AS sessions,
  round(sumIf(weight, exits > 0)) AS sessions_with_exit,
  round(100 * (1 - sumIf(weight, exits > 0) / sum(weight)), 3) AS exit_free_pct,
  sum(sigterms) AS sigterm_exits,
  topKIf(5)(first_exit, exits > 0) AS how
FROM (
  SELECT properties.session_id AS session, properties.app_version AS version, properties.platform AS platform,
    properties.child_role AS helper, properties.runtime_mode AS runtime,
    countIf(properties.ready_ms IS NOT NULL) AS starts,
    countIf(properties.phase = 'adopted') AS adoptions,
    if(starts > 0, 1, 1 / ifNull(max(toFloat(properties.sample_rate)), 1)) AS weight,
    countIf(properties.phase = 'exited') AS exits,
    countIf(properties.phase = 'exited' AND properties.exit_signal = 'SIGTERM') AS sigterms,
    anyIf(concat(ifNull(toString(properties.exit_signal), ''), ' ', ifNull(toString(properties.exit_code), '')), properties.phase = 'exited') AS first_exit
  FROM events
  WHERE event = 'bun_aot_runtime_health' AND timestamp >= now() - INTERVAL 3 DAY
    AND ifNull(properties.daemon_kind, '') != 'provider_relay'
  GROUP BY session, version, platform, helper, runtime
  HAVING starts > 0 OR adoptions > 0
)
GROUP BY version, platform, helper, runtime
ORDER BY version DESC, platform, helper, runtime
```

### How a macOS terminal daemon ended

launchd starts the daemon on macOS, so the app never sees its exit code. Before the next start takes over the old launchd job, the app keeps what launchd says about it, for Node and Bun alike. `daemon_job` says what it found:

| `daemon_job` | Meaning                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `stopped`    | The job was still there and named this daemon, so `exit_code` or `exit_signal` is this daemon's                 |
| `missing`    | The job was gone. A logout does that, but so does a crash followed by a logout: never count it as harmless      |
| `unread`     | Nothing certain: the job was not readable, named another daemon, or the daemon did not run under launchd at all |

- **`exited`** rows are ends the running app saw. `exit_code = 0` means the daemon was asked to stop, which the count of `exited` rows alone does not show.
- **`found_ended`** rows of macOS are ends the app found when it started. A clean exit sends nothing. `stopped` rows follow the same rule on Node and Bun. `missing` and `unread` rows come only from Bun, which leaves a file behind when it ends without being asked. **Never compare those two with Node.**
- **One row per ended daemon, with one rare exception.** Only the daemon named by the current pid record is reported, and every later daemon replaces that record. An app session never reports the same daemon twice. A repeat needs all of this: the start found the end, launchd then failed to remove the old job, no new daemon started, and the app was started again.
- `SIGKILL` can be a force quit, macOS ending the daemon under memory pressure, or macOS refusing its signature. Nothing here tells these apart.
- `exit_code = 1` can be a crash, or a daemon that ended itself because its login session was gone.
- Ends are missed when the daemon held the second launchd slot after a live handover, when Orca itself ended it, and after a restart of the Mac. The first is missed on Node and shows as `unread` on Bun.
- A daemon that crashed just before a planned restart or replacement may show as `unread` in its `exited` row, because Orca can't always tell that crash from its own stop.

**Node against Bun, per 1,000 app sessions.** `exited` and `found_ended` rows are never sampled, but a Node daemon the app found running sends its `adopted` row only 1 time in 10. So don't divide by installs or by raw `adopted` counts: this query gives such a session the weight 10. Compare within one version and chip.

```sql
SELECT version, arch, runtime,
  round(sum(weight)) AS sessions,
  sum(seen) AS ends_seen, sum(found_same) AS ends_found, sum(found_other) AS ends_found_other_version,
  round(1000 * (sum(seen) + sum(found_same)) / nullIf(sum(weight), 0), 2) AS ends_per_1000_sessions
FROM (
  SELECT properties.session_id AS session, properties.app_version AS version, properties.arch AS arch,
    properties.runtime_mode AS runtime,
    countIf(properties.ready_ms IS NOT NULL) AS starts,
    countIf(properties.phase = 'adopted') AS adoptions,
    multiIf(starts > 0, 1, adoptions > 0, 1 / ifNull(max(toFloat(properties.sample_rate)), 1), 0) AS weight,
    countIf(properties.daemon_job = 'stopped' AND properties.phase = 'exited'
      AND (properties.exit_signal IS NOT NULL OR toString(properties.exit_code) != '0')) AS seen,
    countIf(properties.daemon_job = 'stopped' AND properties.phase = 'found_ended'
      AND properties.daemon_app_version_match = 'same') AS found_same,
    countIf(properties.daemon_job = 'stopped' AND properties.phase = 'found_ended'
      AND ifNull(properties.daemon_app_version_match, 'unknown') != 'same') AS found_other
  FROM events
  WHERE event = 'bun_aot_runtime_health'
    AND properties.platform = 'darwin'
    AND properties.child_role = 'daemon'
    AND properties.daemon_kind = 'terminal'
    AND timestamp >= now() - INTERVAL 7 DAY
  GROUP BY session, version, arch, runtime
)
GROUP BY version, arch, runtime
ORDER BY version DESC, arch, runtime
```

- `version` is the app that reports. Only `ends_found` (`daemon_app_version_match = 'same'`) belongs to that version's daemon. `ends_found_other_version` is about a daemon from another or an unknown version, so the rate leaves it out. `exited` rows don't carry that field, so `ends_seen` can include a daemon that an older version started.
- A session that only found an ended daemon has the weight 0, because that daemon ran in an earlier session, which is counted under its own runtime. So the rate is empty if the window has no session on that runtime, and an end near the start of the window can lack its session.

**How they ended**, in plain counts:

```sql
SELECT properties.app_version AS version, properties.arch AS arch, properties.runtime_mode AS runtime,
  properties.phase AS phase,
  ifNull(toString(properties.exit_signal), concat('code ', toString(properties.exit_code))) AS how,
  uniq(distinct_id) AS macs, count() AS ends
FROM events
WHERE event = 'bun_aot_runtime_health'
  AND properties.phase IN ('exited', 'found_ended')
  AND properties.daemon_job = 'stopped'
  AND (properties.exit_signal IS NOT NULL OR toString(properties.exit_code) != '0')
  AND timestamp >= now() - INTERVAL 7 DAY
GROUP BY version, arch, runtime, phase, how
ORDER BY version DESC, arch, phase, runtime, ends DESC
```

### How a Windows or Linux terminal daemon ended

Nothing there keeps the exit code of a daemon that ended while no app was open. So each terminal daemon keeps a small file while it runs, and removes it as soon as it is asked to stop. A `found_ended` row means the next app start found that file without its daemon, so the daemon crashed or was killed from outside. It has no exit code and no `daemon_job`. Node and Bun follow the same rule, so these rows can be compared. Only a Bun crash also turns Bun off (`auto_disabled`).

- **Node rows start with the first version that writes the file for Node**, and only for daemons that version started. Before that, no row does not mean no crash.
- A daemon the running app knew sends `exited` instead, never both. That row has no exit code if an earlier app session started the daemon.
- **Not counted:** clean and idle stops, daemons that Orca ended itself (restarts, hangs, missed start deadlines), and any end before a restart of the computer. On Windows, ends before the last sign-in are not counted either.
- **Bun crashes found by `orca serve` are missing**, because no Bun switch runs there. Node's are sent.
- A Windows app from before these rows doesn't remove Node's file when it ends a Node daemon. After a downgrade and an update back within one sign-in, that can show as one Node crash too many.

```sql
SELECT platform, version, arch, runtime,
  round(sum(weight)) AS sessions,
  sum(seen) AS ends_seen, sum(seen_without_code) AS ends_seen_without_code, sum(found_same) AS ends_found,
  round(1000 * (sum(seen) + sum(seen_without_code) + sum(found_same)) / nullIf(sum(weight), 0), 2) AS ends_per_1000_sessions
FROM (
  SELECT properties.session_id AS session, properties.platform AS platform,
    properties.app_version AS version, properties.arch AS arch, properties.runtime_mode AS runtime,
    countIf(properties.ready_ms IS NOT NULL) AS starts,
    countIf(properties.phase = 'adopted') AS adoptions,
    multiIf(starts > 0, 1, adoptions > 0, 1 / ifNull(max(toFloat(properties.sample_rate)), 1), 0) AS weight,
    countIf(properties.phase = 'exited'
      AND (properties.exit_signal IS NOT NULL OR toString(properties.exit_code) != '0')) AS seen,
    countIf(properties.phase = 'exited'
      AND properties.exit_signal IS NULL AND properties.exit_code IS NULL) AS seen_without_code,
    countIf(properties.phase = 'found_ended'
      AND properties.daemon_app_version_match = 'same') AS found_same
  FROM events
  WHERE event = 'bun_aot_runtime_health'
    AND properties.platform IN ('win32', 'linux')
    AND properties.child_role = 'daemon'
    AND properties.daemon_kind = 'terminal'
    AND timestamp >= now() - INTERVAL 7 DAY
  GROUP BY session, platform, version, arch, runtime
)
GROUP BY platform, version, arch, runtime
ORDER BY platform, version DESC, arch, runtime
```

Compare within one platform, version and chip. The notes on `sessions` above apply here too.

**What runs the terminal daemon.** On versions after 1.4.321, `bun_aot` should have no `installs_started`, and `installs_kept` should fall to zero. For `electron_node` both `installs_kept` columns count only the 10% sample.

```sql
SELECT
  toDate(timestamp) AS day,
  properties.app_version AS version,
  properties.platform AS platform,
  properties.runtime_mode AS runtime,
  uniqIf(distinct_id, properties.ready_ms IS NOT NULL) AS installs_started,
  uniqIf(distinct_id, properties.phase = 'adopted') AS installs_kept,
  uniqIf(distinct_id, properties.phase = 'adopted'
    AND properties.daemon_app_version_match = 'different') AS installs_kept_from_other_version,
  topKIf(3)(properties.helper_switch, properties.helper_switch IS NOT NULL) AS switches
FROM events
WHERE event = 'bun_aot_runtime_health'
  AND properties.daemon_kind = 'terminal'
  AND timestamp >= now() - INTERVAL 7 DAY
GROUP BY day, version, platform, runtime
ORDER BY day DESC, version DESC, platform, runtime
```

**Memory after 30 minutes.** Compare runtimes only within one `metric`.

```sql
SELECT
  properties.app_version AS version,
  properties.platform AS platform,
  properties.child_role AS helper, properties.daemon_kind AS daemon_kind,
  properties.runtime_mode AS runtime,
  properties.memory_metric AS metric,
  count() AS readings,
  round(quantile(0.5)(toFloat(properties.memory_mb))) AS p50_mb,
  round(quantile(0.95)(toFloat(properties.memory_mb))) AS p95_mb
FROM events
WHERE event = 'bun_aot_runtime_health'
  AND properties.phase = 'memory'
  AND timestamp >= now() - INTERVAL 3 DAY
GROUP BY version, platform, helper, daemon_kind, runtime, metric
ORDER BY version DESC, platform, helper, runtime
```

---

## Ramping macOS

Apps after 1.4.319 read `config/bun-aot-policy/v2/{next,stable}.json`. macOS has two platforms there:

| Platform key      | Macs                                                               |
| ----------------- | ------------------------------------------------------------------ |
| `darwin-pre-14.6` | Below macOS 14.6, where chats failed on the system SQLite (#78037) |
| `darwin`          | macOS 14.6 and later                                               |

To ramp, raise the percentage and `revision` in a PR. Running apps pick it up from `main`, and helpers switch on the next restart. Setting it back to 0 pauses it the same way.

Keep `darwin` at 0 in the unversioned files. Apps up to 1.4.319 read those and have no SQLite of their own; CI rejects any other value.

Hold each step for a day. Continue only if `darwin-pre-14.6` has no more `auto_disabled` or `boot_fallback` than `darwin`:

```sql
SELECT
  if(toInt(splitByChar('.', properties.os_release)[1]) * 100
    + toInt(splitByChar('.', properties.os_release)[2]) < 2306, 'darwin-pre-14.6', 'darwin') AS macs,
  properties.app_version AS version,
  uniqIf(distinct_id, properties.action = 'boot_active') AS active,
  uniqIf(distinct_id, properties.action = 'boot_fallback') AS fallback,
  uniqIf(distinct_id, properties.action = 'auto_disabled'
    AND coalesce(properties.daemon_app_version_match, '') != 'different') AS auto_disabled
FROM events
WHERE event = 'bun_aot_runtime_lifecycle'
  AND properties.platform = 'darwin'
  AND timestamp >= now() - INTERVAL 1 DAY
GROUP BY macs, version
ORDER BY version DESC, macs
```

These events cover helpers that fail to start, including a missing or wrong SQLite. They do not cover a query that fails later, so also check new reports of chats not loading.

---

## Ramping the terminal daemon and computer-use sidecar

These have their own switches, in apps after 1.4.321: `config/bun-aot-policy/staged-helpers/{next,stable}.json` (`next` is release candidates). Do not add these keys to `v2`: apps up to 1.4.321 reject a file with a key they do not know, and then ignore every later change to it, including the kill switch.

| Helper key                       | Runs                                                                  |
| -------------------------------- | --------------------------------------------------------------------- |
| `macos-daemon`                   | The macOS terminal daemon and provider relay. Stays killed, see below |
| `terminal-daemon`                | The Linux and Windows terminal daemon. Stays killed, see below        |
| `macos-computer-sidecar`         | The computer-use sidecar                                              |
| `macos-daemon-v4`                | The fast macOS terminal daemon of 1.4.325. Stays at 0, see below      |
| `macos-daemon-v5`                | The same in later builds, on Apple silicon                            |
| `macos-daemon-v5-x64`            | The same in later builds, on Intel                                    |
| `linux-daemon-v4`                | The fast Linux terminal daemon on deb and rpm. No entry yet, so off   |
| `linux-daemon-appimage-v4`       | The same on AppImages, x64. No entry yet, so off                      |
| `linux-daemon-appimage-arm64-v4` | The same on AppImages, arm64. No entry yet, so off                    |

`linux-server-v2` and `linux-server-arm64-v2` run Orca's server on Bun on SSH and WSL Linux hosts. They have no entry yet, so they are off, even for people who opted in. The same names without `-v2` are retired and must never be used: the releases that read them can stop a healthy server. CI rejects them as unknown keys. `linux-server-daemon` only applies on hosts that already run that server, so it keeps its name.

Before raising either of the two `-v2` keys:

- **Check that few installs still run 1.4.322 to 1.4.324**, or any later release without #89309. The new names keep these apps from moving a host to Bun, but not from harming one that a newer app moved: they look only at the host's records, not at the switch, so on a shared host they can still stop the healthy server. 1.4.322 and 1.4.323 do this over SSH, 1.4.324 also in WSL.
- **The forced-miss run must pass. Until then both switches stay blocked.** The check for a server that hangs before it publishes its port failed its own rule on arm64: 3 of 152 single checks missed a hanging server (x64: 0 of 152). One look that catches a thread running ends a check with "leave it alone". That was recorded for two of the misses and is inferred for the third, a hang while publishing. Each of the three servers was found by another check, but a full recovery after a miss has not been seen yet. The code stays as it is, because stopping a working server is worse than recovering late. The run must show that the desktop checks again by itself and recovers, also after two misses in a row and on a desktop that was connected before: there the status timer no longer retries.
- **Measure again when the check, its limits or the server's timers change.** A server counts as hanging only if, at 25 looks over 2 minutes, every thread sleeps at a known idle wait, and it used less than 1 second of CPU (`IDLE_CPU_TICKS`, 100), wrote less than 1024 bytes in `wchar` and less than 32 KiB in `write_bytes` (server and child processes together), and the server's own `wchar` rose in at most 8 looks. Measured with v1.4.329 on x64 and arm64 runners over SSH, hanging servers reached 5 ticks, 360 bytes, 8 KiB and 3 looks. None of 142 slow or healthy working servers was called hanging in 1,069 checks. Measure again if the lock refresh (`ORCAD_LOCK_HEARTBEAT_MS`) gets faster than once a minute.
- **Know what is still missed.** A server from before the self-exit (v1.4.329 and older) is not found if it hangs in the publish step itself, or in a background read while it polls for `orca-environments.json`. Not measured: WSL and Windows folders, a real suspend, and kernels other than those of the runners. Where `/proc/<pid>/io` is missing or unreadable, no server is ever replaced.

For the sidecar, and for a future daemon under a new name:

| To           | Change that helper's entry to                                                              | People who opted in |
| ------------ | ------------------------------------------------------------------------------------------ | ------------------- |
| Ramp         | `{ "rolloutPercent": 5 }`                                                                  | On Bun              |
| Pause        | `{ "rolloutPercent": 0 }`                                                                  | Stay on Bun         |
| Kill         | `{ "killSwitch": true, "rolloutPercent": 0 }`                                              | Move to Node        |
| Stop all Bun | `"killSwitch": true` at the top of `v2` (and the unversioned files for apps up to 1.4.319) | Move to Node        |

Raise `revision` in every file you change. CI rejects a change without it, and a misspelled key.

- **The shared `darwin` percentage is a ceiling.** They use the same install buckets, so at `darwin` 25 a value of 50 still reaches 25%. `darwin-pre-14.6` caps older Macs the same way.
- **Missing means 0, or Node for the daemons.** With no file, no key or an unreadable cached file, only people who opted in get the Bun sidecar, and nobody gets a Bun daemon. A failed or invalid download keeps the last good policy, so it cannot undo a kill.
- **A running daemon is never touched.** Apps check for a new policy at start and every 4 hours. It applies the next time a daemon starts, usually after an app update, a Mac restart or "Restart terminals". A Mac that stays on one version can keep its Bun daemon for days after a kill.
- **Failures are separate on macOS.** Each of these helpers has its own circuit breaker there. It turns that helper off for the current app version after two failed starts within 10 minutes in one app session. The other helpers share one breaker, which no longer counts these two on macOS. A daemon rarely starts twice in a session, so watch the fallback rate, not `auto_disabled`. The sidecar moves to Electron for the rest of the session after its first failure, so its breaker never sees a second one; watch its fallback rate too.

### Terminal daemon

`macos-daemon` and `terminal-daemon` keep the daemon on Node, because the ahead-of-time compiled Bun daemon is slow with bulk terminal output. Both are killed, and a missing file, key or readable cache also means Node, even for people who opted in. On Linux the provider relay stays on the shared percentage; on macOS it follows `macos-daemon`.

Never turn these two on (CI rejects it): every app that reads them has the slow daemon. A build with a fast one must read a new name, such as `macos-daemon-v4` or `linux-daemon-v4`. Apps skip names they do not know, so raising that one reaches only builds with the fix. The daemon steps, limits and queries below are for that build.

The `*-daemon-v2` and `*-daemon-v3` names are retired and must never be used: 1.4.323 reads v2 but has an older, slower daemon, and 1.4.324 reads v3 but starts a crashed daemon on Bun again, so the next crash loses terminals once more. CI rejects any entry with these names, even one at 0.

From v4 on, one crash of a running Bun terminal daemon sends the next ones of that app version to Node, also when the app was closed at the time. `auto_disabled` rows then carry `error_code = 'jit_daemon_crashed'`, or `jit_daemon_hung` when Orca had to end a daemon that no longer answered. On macOS a restart from the app counts as `jit_daemon_hung` too, but only if the daemon was silent at that moment; the row then has `ended_by_restart = true`. Quitting, updates, idle stops, restarts of a daemon that answers, signing out and restarting the computer do not count.

A daemon can outlive an update. The version that started it is then the one that moves to Node, not the version that finds the crash. `daemon_app_version_match` on these two rows says which it was: `different` means the crashed daemon came from another version than the row's `app_version`, so leave those rows out when you judge that version. `unknown` means the daemon did not record its version; it counts against the current one. The event never says which other version it was.

### Fast terminal daemon on macOS

- **`macos-daemon-v4` stays at 0 for good.** 1.4.325 reads it on both chips and has no Node copy ready when Bun fails, which on Intel can end in a daemon started by the app instead of launchd. At 0 it serves the people who opted in. CI rejects more.
- **Later builds read `macos-daemon-v5` on Apple silicon and `macos-daemon-v5-x64` on Intel**, so the chips ramp apart. Earlier apps skip both names.
- **Before a build with these names ships, both files need a 0% entry for both.** Without one, that build runs the daemon on Node even for people who opted in.
- `helper_switch_name` on `bun_aot_runtime_health` says which name an install read. Rows without it come from 1.4.325 or earlier.
- **A Bun start that misses its deadline** (`launchd_deadline`) no longer ends Bun for that app version at once. Builds whose rows carry `failure_counted` use Node until the app restarts and then try Bun again; the second miss in a row ends it, and a good start clears the first. A crash, a hang in use and `launchd_exited-before-ready` still end it at once. Every miss still sends its fallback row, so the limits below count it as before. The row also has:

| Field               | Values                                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `failure_counted`   | `no`: its time was gone before bootstrap, so nothing is remembered. `first`: remembered for the next start. `off`: Bun is off for this app version on that Mac |
| `launch_step`       | How far it got: `before_bootstrap`, `bootstrap` (`launchctl` itself timed out) or `waiting_for_answer`                                                         |
| `launch_job`        | What launchd last said about the job: `starting` (never ran), `running`, `stopped`, `missing` or `unreadable`                                                  |
| `launch_time_left`  | How much of the 15 s was left when Bun's part began: `none`, `lt_5s`, `5s_10s`, `gte_10s`. Looking for a running daemon and replacing it uses the same 15 s    |
| `previous_job_wait` | Time to release the previous launchd job: `lt_1s`, `1s_3s`, `gte_3s`                                                                                           |
| `launch_slept`      | The Mac woke from sleep during Bun's part. Sleep counts towards both the deadline and `failure_ms`                                                             |

`failure_ms` covers Bun's part up to the switch to Node, including stopping its job and the wait for Node's copy, so it can exceed 15 s without sleep. `after_slow_start = true` on a good start says the one before it was given up on without an answer: that Mac was slow, Bun was not broken.

- **A failed download is a `bun_aot_runtime_lifecycle` row** with `action = 'download_failed'` and `component = 'daemon_jit'`. `signature_invalid` and `self_check_failed` block the version on that Mac. `signature_timeout` and `self_check_timeout` keep the download and check it again at the next app start; the third one ends in `_gave_up` and blocks the version. Apps without these four values send the first two for a timeout as well.

### Fast terminal daemon on Linux

`linux-daemon-v4` and the AppImage names run the terminal daemon on the `orca-runtime` that ships in the app, so there is nothing to download. Without an entry each stays off, even for people who opted in. The other helpers, the provider relay and `orca serve` ignore these switches.

- **It applies to the next daemon.** A running one stays, so the first one after someone is selected is usually still Node.
- **AppImages have their own names**, `linux-daemon-appimage-v4` on x64 and `linux-daemon-appimage-arm64-v4`, because Bun replaces a different Node daemon there. They run Bun only from a complete extracted copy of the same version; until that copy exists they use Node. Earlier apps skip both names.
- **AppImages up to 1.4.329 read `linux-daemon-v4`**, so an entry for deb and rpm reaches those too. Give deb and rpm a new name if that is not wanted.
- `helper_switch_name` on `bun_aot_runtime_health` says which name an install read, on Bun and on Node. An AppImage without the extracted copy does not read its name. Use `linux_package_type` and `arch` to split every row, also failures and `auto_disabled`; builds before the AppImage names do not send it on these events.
- **One failed start turns it off** for that app version on that install. `auto_disabled` then has an `error_code` that starts with `jit_daemon_`, the role's older name. The other helpers are not affected, and their failures do not affect it. A start that hangs delays the first terminal by about 4 s, once per version.
- **Killing it or opting out** leaves a running daemon alone. The next one is Node.

`selected` counts only installs where a daemon then started, on Bun or Node, because failed starts and fallbacks do not carry `helper_switch`.

```sql
SELECT properties.app_version AS version,
  properties.linux_package_type AS package,
  properties.arch AS arch,
  uniqIf(distinct_id, properties.helper_switch = 'on') AS selected,
  uniqIf(distinct_id, properties.runtime_mode = 'bun_aot' AND properties.ready_ms IS NOT NULL) AS started,
  uniqIf(distinct_id, properties.fallback_reason IS NOT NULL) AS fell_back,
  uniqIf(distinct_id, properties.runtime_mode = 'bun_aot' AND properties.phase = 'exited') AS exited,
  topKIf(3)(properties.fallback_reason, properties.fallback_reason IS NOT NULL) AS reasons
FROM events
WHERE event = 'bun_aot_runtime_health'
  AND properties.platform = 'linux'
  AND properties.child_role = 'daemon'
  AND properties.daemon_kind = 'terminal'
  AND timestamp >= now() - INTERVAL 3 DAY
GROUP BY version, package, arch
ORDER BY version DESC
```

### Steps

Suggested: 0 (opted in only) → 5 → 10 → 25, `next` before `stable`. Hold each step for 3 days **and** until 200 Macs have started a Bun daemon, because daemons start rarely. Raise `darwin` first to go past it.

The limits below are starting points, not measured baselines. Set them again from the opted-in step.

| Check, on arm64 Macs                                         | Go        | Pause            | Kill           |
| ------------------------------------------------------------ | --------- | ---------------- | -------------- |
| Macs that fell back to Node, of Macs that tried Bun          | < 1%      | ≥ 1%             | ≥ 5%           |
| p95 `ready_ms`, Bun against Node                             | No slower | > 1 s slower     | n/a            |
| Macs whose daemon died (`died_respawn`), Bun against Node    | No higher | > 1.25x          | > 2x           |
| Reports of lost terminals or repeated privacy prompts on Bun | None      | One, unexplained | One, confirmed |

`child_role` and the common `platform` and `arch` properties identify the daemon, and `enrollment` splits opted-in from rollout. Node starts carry no `enrollment`. For the sidecar, use `child_role = 'sidecar'` in the query below. Its `ready_ms` runs from start to the first answer, so it includes the first request. It starts only when someone uses computer use, so expect far fewer Macs than for the daemon.

| Sidecar `fallback_reason`  | Meaning                                                                  |
| -------------------------- | ------------------------------------------------------------------------ |
| `peer_refused`             | The macOS helper did not accept the Bun sidecar; the request was retried |
| `exit_before_ready`        | It exited before its first successful answer                             |
| `startup_timeout`          | A request took over 60 s before its first successful answer              |
| `spawn_error`, `ipc_error` | It could not be started, or its connection failed                        |

**Starts and fallbacks**

```sql
SELECT
  properties.app_version AS version,
  properties.runtime_mode AS runtime,
  properties.enrollment AS enrollment,
  uniqIf(distinct_id, properties.ready_ms IS NOT NULL) AS macs_started,
  uniqIf(distinct_id, properties.fallback_reason IS NOT NULL) AS macs_fell_back,
  topK(3)(properties.fallback_reason) AS reasons,
  quantileIf(0.95)(toFloat(properties.ready_ms), properties.ready_ms IS NOT NULL) AS p95_ready_ms
FROM events
WHERE event = 'bun_aot_runtime_health'
  AND properties.child_role = 'daemon'
  AND properties.platform = 'darwin'
  AND properties.arch = 'arm64'
  AND timestamp >= now() - INTERVAL 3 DAY
GROUP BY version, runtime, enrollment
ORDER BY version DESC, runtime, enrollment
```

A fallback is recorded on the `electron_node` row, with its `enrollment`. The rate is `macs_fell_back / (macs_fell_back + macs_started on bun_aot)` for the same version and enrollment.

**Breaker trips.** The ramp query above counts these in `auto_disabled` too, though the other helpers stay on.

```sql
SELECT properties.enrollment AS enrollment, properties.error_code AS reason, uniq(distinct_id) AS macs
FROM events
WHERE event = 'bun_aot_runtime_lifecycle'
  AND properties.action = 'auto_disabled'
  AND properties.platform = 'darwin'
  AND properties.error_code LIKE 'daemon_%'
  AND timestamp >= now() - INTERVAL 3 DAY
GROUP BY enrollment, reason
ORDER BY macs DESC
```

**Daemons that died while running, up to 1.4.321.** That event does not name the runtime, so this uses the one the Mac last started. For later versions use the exits query above, which does.

```sql
SELECT
  started.runtime AS runtime,
  uniq(started.mac) AS macs,
  uniqIf(started.mac, died.mac != '') AS macs_with_a_death
FROM (
  SELECT distinct_id AS mac, argMax(properties.runtime_mode, timestamp) AS runtime
  FROM events
  WHERE event = 'bun_aot_runtime_health'
    AND properties.child_role = 'daemon'
    AND properties.ready_ms IS NOT NULL
    AND properties.platform = 'darwin'
    AND properties.arch = 'arm64'
    AND timestamp >= now() - INTERVAL 7 DAY
  GROUP BY mac
) AS started
LEFT JOIN (
  SELECT DISTINCT distinct_id AS mac
  FROM events
  WHERE event = 'daemon_lifecycle'
    AND properties.reason = 'died_respawn'
    AND timestamp >= now() - INTERVAL 7 DAY
) AS died ON died.mac = started.mac
GROUP BY runtime
```
