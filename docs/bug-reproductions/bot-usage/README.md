# Bot usage: accounting contract and performance assessment

This report is a read-only partial delivery for [#60580](https://github.com/stablyai/orca/issues/60580). It does not enforce a daily budget. All measurements below use generated counters, not user transcripts, credentials or model calls.

## What the original 113 MB meant

113,066,701 bytes was `JSON.stringify(dailyAggregates)` for 10,000 sessions active on each of 30 days, with one model and one location: 300,000 synthetic deduplicated usage events and 300,000 session/day rows. It was not RSS, a complete persisted report or an RPC response. That first benchmark measured a warm aggregate query; its net heap delta did not measure source parsing, hydration, full snapshots or peak process memory.

The complete report also contains lifetime session/model/location summaries. Its measured persisted size was 128,455,766 bytes. The equivalent main grouping has 30 daily rows (11,221 bytes) and a 15,400,286-byte full report. These are actual file sizes, not estimates from object counts. `main` in the benchmark means the grouping and report shape at `origin/main` (`c8e41150ab`); the same current store loader is used for a controlled comparison. Main has no bot-usage endpoint, so its query result is not a bot-accounting baseline.

## Improvement: lossless derived projection

The scan worker now builds two projections from the existing deduplicated per-source records:

- Ordinary `dailyAggregates`, at main's day/model/location granularity, for Stats & Usage.
- Optional `sessionDaily`, in the same report, with dictionaries for session identity and dimensions, numeric columns for counters, and scalars for constant columns. Cache writes of one hour, long-context subsets, reasoning, inferred pricing and unknown model identity are retained.

This adds no collector, per-turn write, ledger, retention policy or provider parser. No history or attribution is dropped to save space. Source checkpoints and ownership keys remain in their existing worker-owned sidecars. A query indexes compact row numbers, prices the small canonical aggregates for host totals, and expands only requested session details. Its cache is weakly keyed by the current projection; publishing another scan replaces the generation. The general Stats UI never receives the compact details through its existing snapshot response.

The projection has a version and checksum and is bound to the canonical session/aggregate basis and scan start/completion generation. A legacy writer can continue reading the ordinary daily rows. If it rescans while retaining an unknown `sessionDaily` field, the generation invalidates those old details, even if coarse totals happen to remain identical. Old reports without details remain explicitly unattributed until a normal successful scan rebuilds them. An invalid optional projection within an otherwise valid report is discarded without erasing canonical Stats data. Claude's existing outer report checksum still rejects the whole report if its file is physically corrupted; this policy is unchanged.

## Reproduction and method

```sh
pnpm build:orcad
ORCA_BACKGROUND_LAUNCH=1 node config/scripts/performance/bot-usage/bot-usage-report-benchmark.mjs
```

Each benchmark child has a built-in 900-second timeout; GNU coreutils is not required.

The script uses the package's pinned Node 24.22.3 and real aggregation/store/writer code on macOS arm64. Each measurement runs in a new foreground process, with explicit GC and three repetitions. Files are process-cold but OS page caches are warm; this is not a cold-disk or full Electron application benchmark. It does not start an app window, discover real provider homes or refresh credentials. Output files and raw measurements live in `out/bot-usage/evaluation`.

The representative workload is 10 bots represented by six sessions each, 30 days and 100 distinct normalized events per session/day: 180,000 events, 1,800 detail rows, two models and ten locations. Counters vary. The extreme workload is the original 10,000-session / 300,000-event concentrated case. A second extreme varies counters to avoid measuring only constant-column compression. Each query selects seven days and six representative sessions, or one extreme session. All initial/compact token totals must agree before timings are accepted. The raw events are already normalized, unique usage inputs; this benchmark does not measure transcript parsing or deduplication throughput.

### Full report persistence

| Workload               | Main-equivalent report | Initial expanded report | Compact report |
| ---------------------- | ---------------------: | ----------------------: | -------------: |
| Representative, varied |              319,609 B |               803,520 B |      447,050 B |
| Extreme, constant      |           15,400,286 B |           128,455,766 B |   17,819,737 B |
| Extreme, varied        |           15,576,030 B |           129,592,859 B |   23,156,944 B |

The extra compact data above main is necessary to distinguish sessions that share a model, location and calendar day. Coarse data alone cannot answer which chat or worker used those tokens. The constant extreme reduces total persisted bytes by 86%; the varied extreme reduces them by 82%. Retention is unchanged.

### Isolated process measurements

Indicative medians of the original three-run assessment; the post-review repeat is recorded below. Peak RSS includes the diagnostic process and its scan worker threads; backend heap is V8 heap in the caller isolate after GC. Values do not describe the entire Orca application.

| Extreme constant                                           | Main-equivalent | Initial expanded |  Compact |
| ---------------------------------------------------------- | --------------: | ---------------: | -------: |
| Cold store load                                            |          225 ms |          1216 ms |   319 ms |
| Peak RSS through first/warm queries                        |         214 MiB |          968 MiB |  301 MiB |
| Retained backend heap after queries                        |        17.8 MiB |         88.6 MiB | 27.2 MiB |
| First aggregate query                                      |               — |          63.2 ms |   8.8 ms |
| Warm aggregate query                                       |               — |         0.005 ms | 0.014 ms |
| Full-report serialization                                  |         12.3 ms |          98.1 ms |  16.3 ms |
| Durable snapshot write, including serialization            |           29 ms |           181 ms |    36 ms |
| Worker message transfer, including worker start/file parse |           75 ms |           508 ms |    86 ms |

Representative loads are 0.89 / 1.57 / 2.44 ms (main / initial / compact), with peak RSS of 67.7 / 70.3 / 73.8 MiB. Compact details cost a small amount of dictionary/decoding work; warm timing is not universally lower than expanded objects, but no longer requires retaining them. In the varied extreme, compact peak RSS is approximately 364 MiB versus 970 MiB initially and 216 MiB at main's coarser granularity. Varied cold loads are 229 / 1,230 / 422 ms (main / initial / compact). The varied compact report has more nonconstant columns, as expected. Whole-report load/write remains O(history), and the source scanner still has its existing historical sidecar cost and 60-second idle worker teardown. This change does not claim constant memory, constant refresh cost or a hard retention cap.

## Where materialization and copies occur

| Boundary                      | What happens                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Provider files → scan worker  | Existing scanners parse changed sources, reuse unchanged projections and resume eligible appended JSONL tails. Per-source ownership/checkpoints remain on that worker. This is not done by a bot-usage query.                                                                                                                              |
| Scan worker → usage backend   | A normal refresh transfers all lifetime session summaries, coarse daily rows and compact columns using structured clone. Previously this delivery contained all expanded session/day objects.                                                                                                                                              |
| Persistence                   | The existing snapshot writer serializes the complete report, atomically writes and fsyncs it. Superseded queued writes are skipped, but successful/no-change scans are not generally a write-deduplication boundary. No extra write occurs per bot turn or warm query.                                                                     |
| Cold report load              | Above 8 MiB, the worker parses the full report and returns full `reportText`; the backend parses it again. Compact columns reduce both copies but do not remove this inherited path. Small reports load directly in the backend.                                                                                                           |
| Runtime → usage backend query | Only date labels, provider-native identity claims for the selected bot and excluded identities are sent. Ownership lookup uses existing record/dispatch indexes and a batched assignee query.                                                                                                                                              |
| Usage backend → runtime → CLI | Provider totals, selected entity summaries and the host remainder for the requested range are returned. No daily history, columns or transcripts cross this boundary. Known entity metadata with measurements only outside the requested range is omitted with an explicit count. Entities lacking measurements remain visible as unknown. |

In the extreme measurement, a provider response is approximately 1.2 KB despite the 300,000 source detail rows. The runtime adds bot/host/coverage metadata and the CLI JSON envelope. The readable/JSON CLI was also exercised against a real isolated headless runtime. The usage-cache bytes in its disposable profile remained unchanged across the read. The per-provider 20,000-claim limit is explicit, not silent truncation; it bounds one request's metadata, not retained history.

### Alternatives considered

| Alternative                         | Decision                                                                                                                                                                                                                         |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Filter/aggregate near the source    | Adopted for projection construction and query output. Discarding historical rows outside today's requested bot/date would break future queries and existing Stats views.                                                         |
| Fetch details on demand             | Adopted for decoding/response generation. Re-reading transcript history on every query would violate the read-only cached-report contract. Moving cold source parsing back into the CLI is unnecessary.                          |
| Paginate the expanded history       | Does not fix worker/backend memory, persisted bytes or full-snapshot writes. No raw history is returned to the CLI. Further pagination of very large bot identity rosters can be added separately; current overflow is explicit. |
| Gzip the expanded report            | Could reduce disk bytes but would recreate all expanded objects during hydration and scan transfer. It does not solve the demonstrated RSS amplification.                                                                        |
| New SQLite event ledger             | Could support indexed incremental time-range reads, but duplicates or substantially redesigns today's collectors/persistence. Not required for this partial reporting delivery.                                                  |
| Lower retention or omit attribution | Rejected: would change correctness and coverage to improve the benchmark.                                                                                                                                                        |

## Contract available to a future daily budget

The public report, not `sessionDaily` or a cache file, is the read boundary. `schemaVersion: 1` identifies the response. A consumer can request one persisted calendar day and key observations by host installation identity, bot ID, provider and stable Orca entity ID. Provider-native identities link measurement to retained records; duplicate resumes, forks and replay are handled by the existing source ownership rules and conservative attribution checks. A report is an absolute replaceable snapshot, not an additive debit or monotonic counter.

| Concern                                 | Existing guarantee                                                                                                                                                                                                                                                                                  | Missing for authoritative admission                                                                                                                                                                                                                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Update frequency                        | `bot usage` only hydrates/reads. Stats observation on mount/filter changes requests refresh; five minutes is a staleness throttle, not a timer/SLA. Manual refresh/enable and completed automations may force scans.                                                                                | Continuous or on-demand freshness with a verified source occurrence watermark and bounded lag. An unchanged warm query cannot discover a new turn by itself.                                                                                                                                               |
| Recent usage without re-reading history | An ordinary refresh skips unchanged sources and can incrementally parse eligible tails using existing checkpoints. Warm queries reuse aggregate indexes. Refresh still discovers/stats sources and reads/merges retained source projections.                                                        | A guaranteed bounded incremental ingestion/read path; no promise of O(new events) total refresh work or zero cold rebuild.                                                                                                                                                                                 |
| Days and timezones                      | Raw provider events contain occurrence timestamps; persisted report rows retain host-calendar day labels, plus session lifetime first/last timestamps.                                                                                                                                              | Event timestamps sufficient to recut every charge across timezone/DST boundaries. Historical bucket timezone is not persisted or part of current cache invalidation. Changing the host timezone can reuse old buckets; `aggregationTimezone: null` states that uncertainty.                                |
| Stable identity                         | Bot UUID, Orca chat/worker IDs, durable handle chains, `/clear` lineage and dispatch metadata survive normal restart. Home rotation creates another chat under the same bot; retained old records remain attributable. Source dedup/checkpoints prevent simply summing repeated transcript records. | Immutable turn-time bot ownership through moves/deletion/adoption and complete native-subagent lineage. Current metadata is not proof of exclusive historical ownership. `observedAt` can change on resume; dispatch timestamps have second resolution. `temporalOwnershipVerified: false` is intentional. |
| Prices and unknowns                     | Disjoint token buckets; reasoning is an output subset. `estimatedCostUsd` is null if any attributed model is unpriced; `pricedSubtotalUsd`, `unpricedRows` and inferred-pricing flags preserve the known portion. Missing measurements/providers are null/explicit.                                 | A defined budget unit and pricing version/policy. API equivalents, actual billing and subscription quota are separate quantities; actual billing/quota remain unavailable here.                                                                                                                            |
| Completeness                            | `coverage.complete` remains false, with explicit unsupported providers, remote dispatches, missing records, legacy data and conservative exclusions.                                                                                                                                                | An authority/completeness guarantee before treating a low partial total as remaining allowance. Snapshot invalidation, source removal and rebuilds can decrease reported totals.                                                                                                                           |
| Failure and restart                     | Scan errors and completion timestamps are exposed. Old details can remain readable in memory with a scan error.                                                                                                                                                                                     | After a failed scan changes generation metadata, restart conservatively invalidates mismatched details until a successful scan. This is not a stable debit journal or transactional watermark.                                                                                                             |
| Hosts                                   | Native Claude/Codex are read on the selected host. A headless remote selected with `--environment` computes its own native report. Installation identity is included when published.                                                                                                                | Coverage of SSH/WSL execution namespaces, paired workers and other providers; proven federation identity/dedup across copied histories. No automatic cross-host sum is made.                                                                                                                               |

`lastScanCompletedAt` is collection wall-clock time, not a provider-event high-water mark. Even fresh-looking collection metadata does not establish that all providers/descendants were observed. No new polling, reservation, stop/resume or enforcement consumer is introduced.

### The 400-token remainder

The controlled CLI fixture has a Home session with 180 tokens, a worker with 290, and a deliberately unlinked provider session with 400. The bot total is 470. In that fixture we know why the third session is outside the selected claims. The API cannot infer that fact for arbitrary user history.

`unmatchedHostUsageScope: "host-range-minus-selected-bot"` means **all measured host usage in the requested interval minus consumption attributed to this bot**. It includes other bots, personal work, excluded ambiguous/adopted workers and possibly this bot's work whose records or links were lost. It is neither a per-bot unknown charge nor proof that every remainder token belongs to an unknown owner. Do not distribute it among bots, add it to every bot, or block all bots because it is nonzero.

## Publication recommendation

Suitable for publication as **partial read-only reporting** after the required gate and focused review. The material snapshot amplification has been reduced losslessly, with representative and varied extreme evidence. Remaining history-scale costs, unknown temporal/timezone provenance, non-monotonic snapshots and incomplete provider/host attribution are documented limitations, not an enforcement authority. A hard daily budget still needs separate ingestion/provenance and admission/reservation work.

## Review regression checks

The post-review CLI checks use the real rebuilt headless runtime, SQLite records/dispatches and a disposable provider report. A worker in the bot's own folder is classified only as a worker: Home 180 + worker 290 = 470, with the unrelated 400-token host remainder preserved. When another root holds that worker's native identity, the worker and its dispatched child remain unattributed: Home stays 180 and the host remainder is 690. Both queries leave the provider report bytes unchanged.

The SQLite ownership invariant also excludes a worker reused by two different chats inside the selected graph, including its descendants, and resolves an outside bot's dispatch to a cleared successor. Persisted-report tests distinguish a measured zero remainder from absent host measurements, retaining Claude's unavailable reasoning field and returning zero cost for an empty remainder even when the attributed models are unpriced.

Usage reads open the existing record store without installing the chat host or running its backfill, restored-mail redrive or finished-chat reconciliation. The cached chat-tree index reads that same open store, including on a cold host. Opening the journal still uses its normal initialization and maintenance; this is not a strictly read-only SQLite connection. These corrections change claim admission and empty-result semantics; they add no collection, retention, polling or enforcement work.

The full benchmark was repeated after review (three fresh processes per scenario/variant/mode). Persisted JSON sizes and provider response bytes are unchanged. Constant-extreme cold load medians were 237 / 1,185 / 304 ms (main / initial / compact), with peak RSS 220 / 971 / 298 MiB and retained backend heap 17.7 / 88.6 / 27.2 MiB. First bot queries were 60.0 / 8.1 ms (initial / compact). Varied-extreme cold loads were 218 / 1,204 / 423 ms, with peak RSS 219 / 975 / 364 MiB. Representative cold loads were 0.95 / 1.59 / 2.38 ms, with peak RSS 68.0 / 70.6 / 73.9 MiB. Provider response sizes remain 2,968 B representative and 1,177 B constant-extreme (1,171 / 1,183 B varied initial / compact). The residual full-snapshot refresh transfers and original measurement caveats still apply. This benchmark measures provider aggregate queries, not end-to-end SQLite graph attribution.
