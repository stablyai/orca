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

| Event                       | Key Properties                                                                                          | Emitted From                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `app_opened`                | `bun_aot_runtime_enabled: boolean`                                                                      | `src/main/telemetry/client.ts`                                                                                |
| `bun_aot_runtime_lifecycle` | `action`, `platform`, `arch`, `duration_ms?`, `bytes?`, `error_code?`                                   | `src/main/runtime/bun-aot-runtime-manager.ts`                                                                 |
| `bun_aot_runtime_health`    | `runtime_mode` (`bun_aot` \| `electron_node`), `child_role`, `ready_ms?`, `rss_mb?`, `fallback_reason?` | `src/main/telemetry/bun-aot-runtime-health.ts` (daemon, backend, scanner; sidecar has no ready handshake yet) |

---

## Dashboard Tiles & 100% Graduation Criteria

| #     | Tile                                               | Metric / HogQL                                                                                                                          | 100% Go / No-Go Threshold                                                  |
| ----- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **1** | **Opt-In & Boot Funnel**                           | `download_started` → `download_succeeded` → `boot_active` (broken down by `platform`, `arch`)                                           | ≥ 98% `download_succeeded` → `boot_active` conversion                      |
| **2** | **Download Reliability & Stall Escape-Hatch Rate** | Counts of `download_succeeded`, `download_stalled`, `download_cancelled`, `download_failed` + top `error_code`                          | `< 1.0%` failed; `< 2.0%` stalled                                          |
| **3** | **Helper Startup Latency (p50 / p95)**             | `quantile(0.50/0.95)(toFloat(properties.ready_ms))` on `bun_aot_runtime_health`, grouped by `runtime_mode`, `child_role`                | `bun_aot` p50 & p95 strictly faster than `electron_node`                   |
| **4** | **Resident Memory Savings (p50 / p95 RSS)**        | `quantile(0.50/0.95)(toFloat(properties.rss_mb))` on `bun_aot_runtime_health`, grouped by `runtime_mode`, `child_role`                  | `bun_aot` p50 & p95 strictly lower than `electron_node`                    |
| **5** | **Stability & Crash Parity**                       | `daemon_start_failed` + `bun_aot_runtime_lifecycle (action='boot_fallback')` per 1,000 `app_opened`, split by `bun_aot_runtime_enabled` | `bun_aot` crash/fallback rate ≤ `electron_node` baseline across all 3 OSes |
