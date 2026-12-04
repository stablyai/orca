# Design: Mobile Agents Tab — Server-Side Pagination & Virtualized Grouped Lists

**Status:** Final (source-only design, D4/D5 revision + final load-order review). §7 **Load order (final)** decides what is loaded first and wins over any earlier line it disagrees with; §8 is the PR 1 build spec.  
**Author:** Design task (`task_66fb0747549d` / D1 `task_d08164f00857` / D2 `task_76bb8e7987c6` / D3 `task_e16280ba641e` / D4 `task_b14367764fe0`)  
**Target:** Orca Mobile (React Native / iOS & Android) + Orca Desktop Runtime RPC  
**Scope:** Engineering design doc (source-only)

---

## 1. Current Agents Tab: End-to-End Audit

### 1.1 Data flow, RPC path, and staged replies

The native mobile Agents tab (`mobile/src/home/tabs/MobileHomeAgentsTab.tsx:39-275`) does **not** have a dedicated RPC. It reads from `useMobileHomeData()` (`mobile/src/home/use-mobile-home-data.ts:64-322`), which runs one `homeWorktreeCountsQuery` per paired host (`mobile/src/home/use-mobile-home-data.ts:97-120`):

1. **Query invocation**: `homeWorktreeCountsQuery` (`mobile/src/worktree/catalog/home-host-worktree-fetch.ts:50-104`) calls `readWorktreeCatalogSnapshot(client, previous?.catalog)` (`:58`).
2. **Full-catalog RPC**: `readWorktreeCatalogSnapshot` (`mobile/src/worktree/catalog/worktree-catalog-snapshot-client.ts:261-286`) calls `worktree.ps` (`mobile/src/worktree/catalog/worktree-catalog-operations.ts:8-16`) with `limit: WORKTREE_PS_FULL_LIMIT` (`10_000`, `worktree-catalog-snapshot-client.ts:7, 94-97`), `afterSnapshotId`, and `acceptRowDelta: true`.
3. **Staged-reply path (PR #52681 vs. PR #56671)**:
   - Unlike the hosted workspace-list web page — which crosses the 8 MiB native-to-WebView bridge and uses `rpc.callInParts` / `reply_in_parts` from PR #56671 (`mobile/src/mobile-web-shell/bridge/client-state/bridge-client-reply-in-parts.ts:18-125`, `src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts:53-72, 155-173`) — the Agents tab is drawn **natively** by React Native.
   - Its `worktree.ps` calls travel through `createStableLogicalRpcClient` (`mobile/src/transport/connection/stable-logical-rpc-client.ts:75-109`). The app advertises `rpc.staged-reply.v1` (`mobile/src/transport/connection/mobile-runtime-client-capabilities.ts:71`).
   - On the desktop, `RuntimeRpcStagedReplies.stagerFor()` (`src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts:216-238`) intercepts any reply exceeding the 4 MiB single-frame ceiling (capped at 64 MiB per reply and 128 MiB total across all clients, `:18, 98-106`, `src/shared/remote-runtime/rpc/runtime-rpc-staged-reply.ts:23`) and replies with `reply_staged`.
   - `stable-logical-rpc-client.ts:89` hands that error to `readMobileStagedReply()` (`mobile/src/transport/rpc/rpc-staged-reply-read.ts:18-62`), which reads 1 Mi-char chunks via `rpc.readStagedReply` (up to `MOBILE_STAGED_REPLY_MAX_CHARS = 32 Mi` chars, `:12`) and `JSON.parse`s the full joined reply in JS memory.
   - **Relayed paired-host gap**: `effectiveStagedReplyCapabilities()` (`src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts:75-82`) and `src/main/runtime/mobile-desktop-relay/relayed-phone-frames.ts:42` strip `rpc.staged-reply.v1` for delegated phones relayed through a desktop. Any paired host whose `worktree.ps` exceeds 4 MiB fails outright.
4. **Shared consumers of `worktreeInfo[hostId]` and `homeWorktreeCountsKey`**:
   - `MobileHomeScreen.tsx:303` (`agentsBadge={data.agentsNeedingYou.length}` from `selectAgentsNeedingYou`, `use-mobile-home-data.ts:253`).
   - `MobileHomeFeedTab.tsx:105, 141` (`Active` agents strip via `useHomeActiveAgents`, `mobile/src/home/use-home-active-agents.ts:18-53`).
   - `MobileHomeDesktopRow.tsx:70` (`totalWorktrees` and `activeCount` per desktop card).
   - `useHomeBots` (`mobile/src/home/bots/use-home-bots.ts:148`, `mobile/src/home/bots/home-bot-rows.ts:193, 258-295`), which reads arbitrary bot-home agents, cross-workspace bot workers, group-room pane membership (`byPane`), and `unreadWorktreeIds`.
   - `cachedHostWorktrees()` (`mobile/src/host-screen/catalog/host-list-queries.ts:119-133`), which borrows `homeWorktreeCountsKey(hostId)?.catalog` to seed the wide-layout host list.

### 1.2 Caching, delta sync, and refresh

- **Desktop snapshot cache**: `worktree.ps` (`src/main/runtime/rpc/methods/workspaces/worktree-catalog-methods.ts:26-69`) coarsens activity stamps (`coarsenWorktreePsActivity`, `:64`) and calls `resolveWorktreeCatalogSnapshot()` (`src/main/runtime/rpc/workspace-client-views/worktree-catalog-snapshot.ts:211-249`). The server stores only row hashes (`WorktreeCatalogRowHashes`, `RECENT_SNAPSHOT_LIMIT = 16`, `:16-19, 76-164`). Subsequent polls return `{ unchanged: true }` or `{ baseSnapshotId, rowsFromBase }`.
- **Workspace-granular delta amplification**: Because `RuntimeWorktreePsSummary` embeds `agents: RuntimeWorktreeAgentRow[]` (`src/shared/worktree/catalog/runtime-worktree-contracts.ts:146`), hashing happens per **workspace**, not per agent. When **1** agent changes inside a workspace with **940 agents**, the entire workspace hash changes and the desktop re-sends **all 940 `RuntimeWorktreeAgentRow` objects** in `rowsFromBase`.
- **Mobile cache & triggers**: `homeWorktreeCountsQuery` (`home-host-worktree-fetch.ts:77-103`) uses `staleTime: 3000 ms`, `gcTime: Infinity`, `refetchOnWindowFocus: true`, and invalidates on `sidebarInputsChanged`, `worktreesChanged`, `reposChanged`, `agentListChanged`, and `worktreeRowsChanged` (`floorMs: 3000`). Cold-storage persistence strips `agents: []` (`:94-103`, invariant K1).
- **30-second clock tick**: `useNow(30_000, homeFocused)` (`use-mobile-home-data.ts:210`) updates `now` every 30s, which rebuilds `agentList` (`:243-252`), re-runs `buildAgentList()` (`MobileHomeAgentsTab.tsx:80-83`), and passes a new `now` prop to every mounted `MobileAgentListRow` — defeating `memo(..., areStructurallyEqual)` (`MobileAgentListRows.tsx:153, 365`).

### 1.3 Sorting, grouping, and rendering

1. `homeAgentEntries()` (`mobile/src/worktree/catalog/home-worktree-info.ts:57-75`) flattens every unarchived workspace's `agents` array into `HomeAgentEntry[]`.
2. `hostAgents()` (`mobile/src/agents/agent-list-rows.ts:91-150`) filters unlisted/cleared agents, builds a `Map`, runs `flattenAgentRowLineage()` across all agents on the host, and constructs `AgentListRow` trees.
3. `buildAgentList()` (`mobile/src/agents/agent-list-model.ts:91-244`) groups by `status` (default), `workspace`, `project`, `agent`, or `desktop`, sorting every group synchronously on the JS thread. Under `status`, `idle` rows fold into a single expandable row at the bottom (`agent-list-model.ts:186-198`, `MobileAgentListRows.tsx:127-147`); under all other groupings, every group and every row renders expanded.
4. **Zero virtualization**: `MobileHomeAgentsTab.tsx:235-254` renders inside a plain `ScrollAnimated.ScrollView` — **not** `SectionList` or `FlatList`, even though `mobile/src/host-screen/workspace-list/host-workspace-list.tsx:326` and `mobile/src/agent-history/MobileAgentSessionHistoryList.tsx:68` already use `SectionList`.
5. **Heavy per-row tree**: Each `MobileAgentListRow` (`MobileAgentListRows.tsx:153-365`) mounts `SwipeRowActions` (GestureHandler swipeable + animated containers), `Pressable`, `AgentSpinner`, `MobileAgentIcon` / `MobileBotAvatar`, 3–4 `Text` nodes, optional `Bell`, and optional workers toggle — **estimated ~12–18 native views per row**.

### 1.4 Estimated cost at owner scale (4,000 workspaces, 940 agents in one workspace, + paired hosts)

All numeric figures below are **static estimates** derived from the schema in `src/shared/worktree/catalog/runtime-worktree-contracts.ts:38-169` and the synthetic scale fixture in `mobile/src/worktree/catalog/large-catalog-page.test.ts:43-79` (4,030 workspaces, one workspace with 940 agents, ~2,950 total agents), not runtime benchmark measurements:

| Dimension | Estimated current cost at owner scale | Mechanism |
| :--- | :--- | :--- |
| **Initial wire payload** | **~10–11 MB** JSON per full connect (~4–4.5 MB is `agents[]`, ~40%) | `worktree.ps` sends every workspace + full `RuntimeWorktreeAgentRow` (~1.2–1.5 KB/agent including `prompt`, `lastAssistantMessage` up to 8,000 chars, `toolInput`, `activity`, `children`, `subagents`). |
| **Staged-reply round trips** | **11–12 parts** (1 Mi chars each, 6 in flight) | Exceeds 4 MiB frame limit; staged on desktop, joined and parsed whole on phone. |
| **Delta amplification (940-agent workspace)** | **~1.3 MB per 3s poll** (estimated) | Any 1 of 940 agents changing flips the workspace row hash and resends all 940 agents in `rowsFromBase`. |
| **Transient JS heap on parse** | **~50–75 MB** per full read (estimated) | Joined UTF-16 string + `JSON.parse` object graph + `HomeAgentEntry[]` + `AgentListRow[]`. |
| **Mounted native views** | **~18,000–30,000 views** (estimated for 1,200–2,000 non-idle rows) | Unvirtualized `ScrollView` mounts every section and every row eagerly (~15 views/row). |
| **Tab-switch / render stall** | **~600 ms – 2.5 s** (estimated) | Synchronous `hostAgents` + `buildAgentList` + eager mount of 1,200–2,000 `SwipeRowActions` rows. |
| **Periodic jank** | **~200–500 ms every 30s** (+ every 3s delta, estimated) | `useNow(30_000)` passes new `now` prop to all mounted rows, bypassing `React.memo`. |
| **Search keystroke latency** | **~150–400 ms per keystroke** (estimated) | Un-debounced `query` scans 8 string fields per agent (`agent-list-row-text.ts:58-70`) and mounts/unmounts hundreds of `ScrollView` rows. |

---

## 2. Comparable Products

Checked against how comparable products handle this (private record kept separately).

---

## 3. Proposed Design

### 3.1 Architecture Overview & Desktop vs. App-Release Split

Because `MobileHomeAgentsTab` is rendered natively in React Native, **UI and client-RPC changes require an app release**, while **desktop RPC additions ship with desktop updates** (legacy `worktree.ps` contracts for already-released phones remain untouched — see §3.6.1):

| Layer | Ships with | What it does |
| :--- | :--- | :--- |
| **Mobile UI Virtualization (PR 1 — independent)** | **App Store / Play Store release** | Replaces `ScrollView` in `MobileHomeAgentsTab.tsx` with virtualized `Animated.SectionList` + `useMobileHomeTabTitle` scroll adapter (§3.5.4), collapsible group headers, per-section `"Show more"` client slicing in the §7 load order, and a `<RelativeTime>` leaf on existing `worktree.ps` data (legacy status decay keeps today's 30 s model clock, §7.4 item 8). Fixes render cost immediately with zero protocol risk. Build spec: §8. |
| **Desktop Snapshot Paging RPCs (PR 2)** | **Desktop release** | Adds a dedicated, typed `AgentListSnapshotStore` (separate entries/slots from `RuntimeRpcStagedReplies`, reusing its shared bound/lifecycle helpers, §3.2.2); adds `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, `agents.releaseSnapshot`, and scoped `agentActivity.markAllRead` / `clearFinished`, allowlisted in `EXECUTION_HOST_METHODS`. Leaves legacy `worktree.ps` intact. |
| **Mobile Paging Integration (PR 3)** | **App Store / Play Store release** | Wires `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`; cross-host k-way merge with refill frontier & exact/provisional totals; `'List changed · Refresh'` pill; single automatic page-1 restart on `snapshot_expired` (never appending to an old chain); generation-fenced targeted rereads; reconnect capability reset & fallback to PR 1 on older desktops. |
| **Home Bots Snapshot + `omitAgents` (PR 4)** | **Desktop + App follow-up** | Adds bounded/paginated `bots.homeAgentsSnapshot` (stored in `AgentListSnapshotStore` under isolated `'bots-home'` entry kind), migrates Home Bots to it, and only then enables `worktree.ps({ omitAgents: true })` with distinct cache discrimination (`agentsOmitted: true`). |

### 3.2 Dedicated Typed Snapshot Store & Paging RPCs

#### 3.2.1 `agents.listPage` request & response contract

```ts
type AgentsListPageParams = {
  groupBy: 'status' | 'workspace' | 'project' | 'agent' | 'desktop'
  /** Omitted for top-level grouped overview; set (e.g. 'status:done', 'workspace:<id>', 'agent:claude') to page inside one group. */
  groupKey?: string            // max 256 chars
  /** Server-side filters (normalized before hashing into filterHash) */
  query?: string               // max 256 chars
  unreadOnly?: boolean
  showWorkers?: boolean
  /** Opaque base64url cursor bound to snapshotId, runtimeEpoch, revision, filterHash, bodyKind, groupKey, offset; max 1024 chars */
  cursor?: string
  /** Optional snapshotId to read another section/group from an already-opened immutable snapshot */
  snapshotId?: string
  /** Rows per page (default 25, max 50) or groups per page in overview mode (default 20, max 30) */
  limit?: number
  /** Per-group inline preview cap in overview mode for workspace/project/agent/desktop (default 5, max 25).
   *  Under groupBy 'status' the host applies the fixed §7.2 table (25 / 10 / 10 / 10 / 0) and only clamps it down by this value. */
  previewLimit?: number
  /** How many leading groups carry inline previews in a data-grouped overview (default 3, max 12); later groups are header-only (§7.3). */
  previewGroups?: number
}
```

**Compact row DTO (`AgentListPageRow`, estimated ~350–450 bytes vs. ~1,400 bytes in `worktree.ps`)**:
- Canonical identity fields (never mutated or truncated): `paneKey`, `worktreeId`, `repo`, `branch`, `parentPaneKey?`.
- Bounded display fields: `workspaceName` (≤ 160 chars), `title` (≤ 200 chars), `forked`, `dotState`, `timeAt`, `preview` (separately derived, directive-safe, surrogate-safe ≤ 200 chars — §3.6.1), `agentType`, `unread?: boolean` (`undefined` when headless/unknown — §3.5.2), `clearable: boolean`, `workerCount: number`, `bot?`, `freshnessTtlMs?: number` (computed at **read time** via monotonic clock — §3.5.3).
- **Explicit wire sort key**: every row carries `sortKey: { statusRank?: number; sortAt: number; paneKey: string }` (`statusRank` is the §7.1 **sort rank**: the desktop's status rank, except that `interrupted` and `unverifiable` carry `done`'s rank so Done is newest first) and every group carries `groupSortKey: { hasNeedsYou: 0 | 1; latestAt: number; groupKey: string }` so cross-host k-way merges use the exact same ordering keys as the server (§3.3.3).

**Response shape**:
```ts
type AgentsListPageResult = {
  snapshotId: string
  runtimeEpoch: string
  revision: number
  /** Host wall-clock ms stamped atomically when this immutable projection was captured (§3.2.2, §3.4.2) */
  capturedAt: number
  totals: {
    total: number
    needsYou: number
    failed: number
    working: number
    done: number
    idle: number
    unread: number
    clearable: number
  }
  /** Populated in overview mode (no groupKey, no query) */
  groups?: AgentGroupSummary[]
  /** Populated in single-group drill-down or flat search mode */
  items?: AgentListPageRow[]
  nextCursor: string | null
  hasMore: boolean
  /** True when the server stopped packing early to honor the endpoint's UTF-8 envelope budget (§3.2.5) */
  truncatedByBytes?: true
  /** True when an oversized first item had optional display fields dropped to fit the endpoint's budget (§3.2.5) */
  reducedProjection?: true
}
```

#### 3.2.2 Dedicated `AgentListSnapshotStore`, Atomic Capture & Traversal Consistency

**Store isolation decision (dedicated store sharing PR #56671's bound & lifecycle helpers)**:
`AgentListSnapshotStore` is a **dedicated, typed store** with its own entry map, per-owner slot caps, and global byte budget — completely separate from `RuntimeRpcStagedReplies`'s entries and slots (`src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts:85-289`), so agent-list snapshots **cannot displace** hosted `rpc.callInParts` or `reply_staged` replies (and vice versa). Instead of duplicating timer/budget/socket-eviction code, both stores share extracted lifecycle helpers (check-before-evict LRU slot eviction, global byte-cap admission, `unref()`ed idle expiry timer with `refresh()`, and socket-close release).

**Full `AgentListSnapshotStore` contract (transport-owned lifetime)**:
`AgentListSnapshotStore` is owned by `OrcaRuntimeRpcServer` (the RPC transport layer, alongside `RuntimeRpcStagedReplies` in `runtime-rpc-lifecycle.ts`), making it directly accessible to both method dispatch and WebSocket close/teardown hooks.

1. **Isolated entry kinds**:
   - `'agents-list'` (`AgentsListSnapshot`): per-owner cap = **4 slots**.
   - `'bots-home'` (`BotsHomeAgentsSnapshot`, PR 4): per-owner cap = **2 slots**.
   - Entry kinds do not displace each other; LRU eviction only considers entries with the same `(ownerKey, entryKind)`.
2. **Authenticated ownership, local callers, effective visibility & current-authority checks**:
   - Every entry is bound to `ownerKey`:
     - Paired mobile/remote callers: authenticated `deviceId` (delegated phones carry their authenticated caller identity).
     - Local desktop / owner CLI callers (`OWNER_RPC_CALLER_SCOPE`, `src/main/runtime/rpc/callers/rpc-caller-scope.ts:11`): dedicated `'local-owner'` key, isolated from all paired `deviceId`s.
   - **Effective-visibility generation**: Per `src/main/runtime/workspaces/process-listing/workspace-process-listing.ts:141-165`, workspace visibility depends on `runtimeHiddenRepos(this.store)`, hidden hosts, repo-host ownership (`resolveWorktreeHostRouting`), and `visibilitySettings`, not just `visibilityDefaults`. The host maintains a monotonic `effectiveVisibilityGeneration` bumped whenever hidden repos, hidden hosts, repo-host ownership, or workspace visibility settings change.
   - Every snapshot entry records `{ runtimeEpoch, visibilityDefaults, effectiveVisibilityGeneration }`.
   - On **every** read (`agents.listPage`, `agents.listWorkers`, `bots.homeAgentsSnapshot`) and every bulk action referencing `snapshotId`: desktop verifies `entry.ownerKey === callerOwnerKey`, re-runs current caller authorization (`denyRpcMethodForCaller`, `permission: 'workspace'`), and verifies `entry.runtimeEpoch === currentRuntimeEpoch`, `entry.visibilityDefaults === currentVisibilityDefaults`, and `entry.effectiveVisibilityGeneration === currentEffectiveVisibilityGeneration`. If visibility changed or narrowed (e.g., a repo was hidden after capture), desktop **invalidates the snapshot** immediately (drops it and returns `snapshot_expired`) across pages, children (`listWorkers`), Bot data, and bulk actions.
3. **Incremental byte-budget reservation & shared-build cancellation/refund**:
   - Store limits: **16 MiB per single snapshot**, **64 MiB global cap** across all `AgentListSnapshotStore` entries + active transient build reservations.
   - **Incremental reservation during construction**: Rather than guessing a fixed count-based estimate upfront, the builder measures exact UTF-8/projected bytes as rows, groups, and `workerLineageByParent` are materialized, growing its reservation in **256 KiB chunks** against the 16 MiB single / 64 MiB global cap **before** allocating the next chunk (bounding transient overage to at most one 256 KiB chunk). If a chunk growth fails, construction aborts immediately, refunds its entire reservation, and returns `snapshot_budget_exceeded`.
   - **Shared single-flight cancellation & refund ownership**: Concurrent identical opens for `(ownerKey, visibilityDefaults, visGenBefore, filterHash)` share one in-flight build that tracks a ref-counted `waiters: Set<AbortSignal>`. If one caller aborts, only that caller's promise rejects and it is removed from `waiters`; the build continues for remaining waiters. Only when **all** waiters have aborted (`waiters.size === 0`) is the build cancelled, discarded, and its entire transient byte reservation refunded. If `effectiveVisibilityGeneration` changes during the shared build's awaits (item 6), the stale single-flight entry is detached, its reservation is refunded, and the single reacquire runs under the new generation key.
4. **Failed-allocation behavior**:
   - Following `runtime-rpc-staged-replies.ts:103-106`, check `globalBytes - sameOwnerSameKindDisplacedBytes + newBytes <= 64 MiB` **before** evicting any same-owner entry.
   - **Never evict another device's snapshot.**
   - If allocation fails (exceeds 16 MiB or 64 MiB global cap), **refuse the new snapshot** with `snapshot_budget_exceeded` (leaving all existing snapshots untouched). Do **not** promise a paged legacy fallback: legacy `worktree.ps` fetches the **full catalog** and may fail with `reply_too_large` for delegated phones (> 4 MiB). On `snapshot_budget_exceeded`, the client surfaces a bounded inline `"Host busy · Retry"` state (and only offers an explicit full-catalog legacy read on direct non-delegated hosts if needed).
5. **Release, abort, idle expiry & socket close**:
   - **Explicit release**: `agents.releaseSnapshot({ snapshotId })` (ownership-checked) lets the client drop superseded snapshots immediately on filter/search/groupBy change or tab unmount.
   - **Idle expiry**: `60_000 ms` idle timer (`timer.unref?.()`), refreshed on every valid read against `snapshotId`; expiry drops the entry and frees its bytes.
   - **Socket close**: `dropSocket(socket)` frees all entries bound to that direct WebSocket immediately on actual socket close (`runtime-rpc-staged-replies.ts:176-182`). Not every logical connection cutover closes a socket; when an actual socket close does drop a snapshot, the next read receives `snapshot_expired` and triggers clean whole-chain replacement from offset 0 (never appending to the old chain). For delegated phones where the relay-to-execution-host socket outlives a phone drop, the 60s idle TTL + per-owner slot cap bounds retention.
6. **Coherent capture boundary & fail-closed visibility gating (no retry-until-quiet)**:
   - In `workspace-process-listing.ts:43-78, 111-124`, `getWorktreePs` filters visibility (`visibleResolvedWorktreeSnapshot`) *before* awaiting `refreshPtyWorktreeRecordsFromController` and dynamic imports. Reusing that pre-filtered list and stamping `effectiveVisibilityGeneration` after the awaits would let a workspace hidden during the await stay in the snapshot certified under the newer generation.
   - Instead, snapshot construction reads `visGenBefore = effectiveVisibilityGeneration` **before** fetching the **unfiltered** `listResolvedWorktreeSnapshot()` and running the async PTY refresh/imports.
   - At the **synchronous projection capture point** (single Node event-loop turn after all `await`s complete), desktop reads `visGenAfter = effectiveVisibilityGeneration` again:
     - **If `visGenAfter !== visGenBefore` (fail closed)**: discard the in-flight inputs, detach the stale single-flight entry, refund the transient byte reservation, and **reacquire once** from `listResolvedWorktreeSnapshot()` under the new generation. If `effectiveVisibilityGeneration` changes a second time during that single retry, abort and return a defined error (`visibility_changed_during_capture`) rather than certifying stale inputs or retrying unboundedly.
     - **If `visGenAfter === visGenBefore`**: synchronously apply canonical `visibleResolvedWorktreeSnapshot(unfilteredResolvedWorktrees, sourceDefaultsSupported)` to the unfiltered inputs inside that capture turn while atomically sampling `(revision = sourceMutationSeq, capturedAt = Date.now(), monotonicCapturedMs = performance.now(), effectiveVisibilityGeneration = visGenAfter)` alongside `ptysById`, `tabs`, `paneAgentStatuses`, `readAgentListPublication()`, and `agentOrchestrationProjection`.
   - Because filtering and projection happen synchronously on one event-loop turn with a verified generation match, all rows, visibility eligibility, membership, order, groups, `workerLineageByParent`, `revision`, and `capturedAt` belong to one coherent frame. Any mutation after the capture turn increments `sourceMutationSeq` (or `effectiveVisibilityGeneration`), signaling `'List changed · Refresh'` (or invalidating on next read).
7. **Honest progress guarantee & non-appending recovery**:
   - Traversal is **complete and deterministic** (zero lost rows, zero duplicates, zero section-migration drift) **only while the exact snapshot remains retained, visible, and authorized** (within the 60s idle window, 64 MiB store cap, and unchanged `effectiveVisibilityGeneration` / caller authority).
   - Live changes never mutate a retained snapshot; `agents.summary` reports live `(runtimeEpoch, revision)` and triggers the **`List changed · Refresh`** pill when `summary.revision !== activeSnapshot.revision`.
   - On `snapshot_expired`, `not_found`, or `runtimeEpoch` mismatch, recovery **discards the entire old chain and restarts at offset 0 (page 1) once** automatically (never appending a fresh offset-0 page onto an old chain!), displaying `"List refreshed from latest state"`. (Memory figures remain estimates until measured at runtime.)

- **Regression scenario (Points 2 & 3a — store isolation, failed allocation, dirty-during-build & non-appending expiry recovery)**:
  1. Hosted WebView page has 4 active `rpc.callInParts` reads in `RuntimeRpcStagedReplies`. Opening 4 `agents.listPage` views in `AgentListSnapshotStore` does not displace any `callInParts` reply.
  2. Device B tries to open a snapshot when Device A holds 60 MiB of the 64 MiB global cap and Device B's snapshot needs 6 MiB: Device A is **never** evicted; Device B receives `snapshot_budget_exceeded` and falls back cleanly without losing existing UI state.
  3. While Device A browses pages 1→2 of `S1` (`revision: 10`), an agent moves to `Needs you` (`revision: 11`). `S1` stays immutable; `agents.summary` shows **`List changed · Refresh`**. After 65s idle, tapping `"Show 25 more"` returns `snapshot_expired`; Device A discards the old `S1` chain completely (never appending offset 0 to page 2), opens fresh `S2` at page 1 once, and shows `"List refreshed from latest state"`.
  4. *Visibility change during capture await*: While `agents.listPage` is paused across its async refresh boundary, workspace `W1` is hidden and workspace `W2` is unhidden (`effectiveVisibilityGeneration` increments). At the capture point, `visGenAfter !== visGenBefore` fails closed, discards the stale inputs, and reacquires once: the resulting snapshot excludes `W1`, includes `W2`, and is certified under `visGenAfter` (and if visibility changes again during the single retry, returns `visibility_changed_during_capture`).

#### 3.2.3 `agents.summary` (Home Feed & Tab Badge)

- Returns `{ runtimeEpoch, revision, capturedAt, counts: { needsYou, failed, working, done, idle, total }, activePreview: AgentListPageRow[] /* the first `previewLimit` needsYou + working rows in §7.1 order; request param `previewLimit` defaults to 3 (what Feed draws), max 10 */, truncatedByBytes?: true }`, strictly bounded to **≤ 64 KiB UTF-8** (§3.2.5).
- Feeds `MobileHomeScreen.tsx:303` (`agentsBadge`), `MobileHomeFeedTab.tsx:141` (`Active` strip), and the Agents tab's `'List changed · Refresh'` revision check.
- Respects Home's `subscribed: homeFocused` gating (`use-mobile-home-data.ts:119, 133, 160`).

#### 3.2.4 Home Bots Data Ownership & Prerequisites for `omitAgents`

Home Bots (`mobile/src/home/bots/home-bot-rows.ts:193, 258-295`) reads arbitrary bot-home agents (`agentsByHome`), cross-workspace bot workers (`workersByHome`), group-room pane membership (`byPane`), and `unreadWorktreeIds`.

**Contract before any client may pass `omitAgents: true` on `worktree.ps` (PR 4)**:
1. **Bounded, paginated replacement RPC (`bots.homeAgentsSnapshot`)**:
   - Stored in `AgentListSnapshotStore` under isolated entry kind `'bots-home'` (2 slots/owner, 60s idle expiry, same `deviceId`/authority checks).
   - Returns compact bot-scoped summaries (omitting raw `prompt`/`lastAssistantMessage`/`toolInput`) bounded to **≤ 256 KiB UTF-8 full envelope** per page with `snapshotId`, `revision`, `nextCursor`, `hasMore`.
   - **Complete or explicitly partial Bot assembly**: Client fetches all continuation pages (`hasMore === false`) before publishing a complete bot snapshot to `useHomeBots`. If a continuation page fails or expires, client either keeps the last complete bot snapshot or explicitly marks the Bots tab as partial (`botsSnapshotPartial: true` with inline retry) — never silently rendering half-assembled bot workers or group rooms as complete!
2. **Older-host gating**: Client MUST ONLY pass `omitAgents: true` on `worktree.ps` when the host advertises capability for `agents.listPage`, `agents.summary`, **and** `bots.homeAgentsSnapshot` (reset on every reconnect, §3.6.2).
3. **Cache omission semantics & `cachedHostWorktrees()` safety**:
   - `HomeWorktreeCounts` (`home-host-worktree-fetch.ts:33-48`) stores `agentsOmitted: true` (with `agents: undefined`), **never** `agents: []`, under a distinct query-key flag `{ omitAgents }`.
   - `cachedHostWorktrees()` (`mobile/src/host-screen/catalog/host-list-queries.ts:119-133`) checks `!counts?.agentsOmitted` and declines an omitted seed (wide-layout host list reads `hostWorktreeCatalogKey` directly).
   - On desktop, `worktree.ps` keeps separate `WorktreeCatalogRowHashes` instances for full vs. `omitAgents: true` callers so omitted-agent polls never thrash full-catalog delta hashes.

#### 3.2.5 Complete Per-Endpoint UTF-8 Byte Budgets, Delegated Phones & Source Cost

Every new endpoint enforces both input limits and a **hard full-envelope UTF-8 byte ceiling** measured via `Buffer.byteLength(JSON.stringify(fullRpcResponseEnvelope), 'utf8')` — counting RPC envelope metadata, cursors, totals, group headers, and all canonical identity and display fields:

| Endpoint | Input limits | Hard UTF-8 envelope cap | Over-budget / oversized-first-item rule |
| :--- | :--- | :---: | :--- |
| **`agents.listPage`** | `limit ≤ 50` rows / `≤ 30` groups; `previewLimit ≤ 25`, `previewGroups ≤ 12` (≤ 60 preview rows total: status 25+10+10+10 = 55, data groups 3 × 5 = 15 by default); `query/groupKey ≤ 256`; `cursor ≤ 1024` | **256 KiB** | Stop before 256 KiB (`hasMore: true, truncatedByBytes: true, nextCursor`). Oversized first group reduces `previewLimit` down to `0` (header-only); if the header itself still exceeds 256 KiB with zero previews, emit a safe opaque `groupHandle` (trimmed display `title ≤ 160`, canonical target kept intact on host) or return `row_exceeds_page_budget` — **never** truncate a canonical target. Oversized first row drops optional display fields (`reducedProjection: true`, preserving canonical IDs); if canonical IDs + envelope still > 256 KiB, return `row_exceeds_page_budget`. |
| **`agents.summary`** | `previewLimit ≤ 10` (default 3) | **64 KiB** | Pack `counts` + metadata first; pack `activePreview` rows (up to `previewLimit`) while envelope ≤ 64 KiB. Oversized preview row uses `reducedProjection: true` or is omitted from `activePreview` (`truncatedByBytes: true`) so `counts` + `revision` always fit ≤ 64 KiB. |
| **`agents.listWorkers`** | `limit ≤ 50`; `parentPaneKey ≤ 256`; `cursor ≤ 1024` | **128 KiB** | Same packing, `truncatedByBytes`, `reducedProjection: true`, and `row_exceeds_page_budget` rule against **128 KiB**. |
| **`agents.getRows`** | `paneKeys.length ≤ 50`; each key ≤ 256 | **64 KiB** | Pack results while envelope ≤ 64 KiB; remaining keys returned in `unpackedPaneKeys: string[]` so client fetches them in the next chunk. Oversized single row uses `reducedProjection: true`, else per-key `{ kind: 'error', paneKey, code: 'row_exceeds_page_budget' }`. |
| **`bots.homeAgentsSnapshot`** | `limit ≤ 100`; `cursor ≤ 1024` | **256 KiB** | Same packing, `truncatedByBytes`, `reducedProjection: true`, and `row_exceeds_page_budget` rule against **256 KiB**; client assembles all pages before publishing (§3.2.4). |

- **Delegated phones (exact snapshot placement & relay path)**:
  - The immutable snapshot lives on the **execution host** (the paired server whose agents are listed), stored in that execution host's `AgentListSnapshotStore` keyed by authenticated caller `deviceId`.
  - Unlike `rpc.readStagedReply` (which a relaying desktop intercepts locally, causing `effectiveStagedReplyCapabilities` in `runtime-rpc-staged-replies.ts:74-82` to strip `rpc.staged-reply.v1`), all `agents.*` and `bots.homeAgentsSnapshot` methods are standard `EXECUTION_HOST_METHODS` forwarded end-to-end by the relaying desktop. Every reply is strictly **≤ 256 KiB UTF-8** (well under the 4 MiB frame limit), so every snapshot open and offset page read crosses the relay in a single ordinary frame with **zero staged-reply fallback**.
- **Source cost & coalescing (no unrelated index rewrite)**:
  - Opening a snapshot (or answering `agents.summary`) performs **one coalesced projection build** (shared single-flight per `(ownerKey, visibilityDefaults, filterHash)`); reading pages 2..N and `agents.listWorkers` slices the retained immutable snapshot with **zero** process-list scans. No unrelated mandatory index rewrite is required.

- **Regression scenario (Point 3b — per-endpoint budgets & oversized first item)**:
  1. `agents.summary` encounters 10 active rows with huge canonical branch names totaling 70 KiB: desktop emits `counts` + `revision` + the first 7 rows (≤ 64 KiB) with `truncatedByBytes: true` — never exceeding 64 KiB.
  2. `agents.getRows` for 50 `paneKeys` hits 64 KiB after 32 rows: desktop returns those 32 results plus `unpackedPaneKeys` (18 keys), and client fetches the remaining 18 in a second chunk.
  3. On a delegated phone, `agents.listPage` with a single row whose canonical `worktreeId` + `branch` alone exceeds 256 KiB returns `row_exceeds_page_budget` rather than an oversized frame that would fail on the relay.

---

### 3.3 Grouping, UI Pagination, and Cross-Host Merging

#### 3.3.1 What "paginate all data" means in the UI

**Virtualized `Animated.SectionList` + Collapsible Grouped Sections + Bounded Initial Slices + Inline `"Show more"` / Infinite Scroll**:

> Slice sizes, which sections and groups start open, and how groups page are decided in **§7 (final)**. Items 1 and 2 below are kept for the layout rules only; their numbers are superseded.

1. **Default view (`Group by: Status`)**: `Needs you`, `Failed`, `Working`, `Done` start expanded with the §7.2 first slices (25 / 10 / 10 / 10, then inline `Show 25 more · N remaining`); `Idle` is **collapsed by default**, 0 idle rows fetched until tapped; tapping reads one page of 25 from the active snapshot. *(Superseded: `Failed` up to 15 and `Working` up to 25.)*
2. **Data-grouped views (`Workspace`, `Project`, `Agent`, `Computer`)**: Groups show 20 at a time behind an explicit `Show 20 more <groups>` row *(superseded: `onEndReached`)*; collapsible headers keep titles flush-left with trailing right chevron (never a leading left chevron); the first 3 groups in order start expanded with 5 rows + `Show 25 more` *(superseded: "urgent/top-3")*, every other group starts collapsed (0 rows fetched until expanded); a group with more than 25 rows adds `Search inside <workspace>` on the same left rail (PR 3, §7.4 item 8).
3. **Eliminate the 30s full-list re-render**: Move relative time strings (`2m`, `5m`) into a `<RelativeTime at={row.timeAt} />` leaf subscribed to `useNow(30_000)` while keeping legacy status decay handled separately (§3.5.3).

#### 3.3.2 Search & Filter

- Debounced (250 ms) server-side `query` opens a fresh immutable snapshot on each selected/connected host (releasing the prior search snapshot via `agents.releaseSnapshot`) and renders a flat virtualized list in §7.1 row order, Idle included (25 rows/page, next page when the end is reached) with `totals.total`. Clearing search restores the cached grouped view.
- Filters (`groupBy`, `unreadOnly`, `showWorkers`, `hostFilter`) normalize into `filterHash`, bound to both TanStack Query keys and server cursors.

#### 3.3.3 Cross-Host Merging, Refill Frontier & Exact vs. Provisional Totals

When `hostFilter === null` (`All computers`) across multiple paired hosts:
1. **Wire comparison keys & tie-breaks**:
   - Row total order: `(statusRank ASC, sortAt DESC, hostId ASC, paneKey ASC)`, where `statusRank` is the §7.1 sort rank. PR 1 sorts with the same key so the switch to paging reorders nothing.
   - Group total order: `(hasNeedsYou DESC, latestAt DESC, hostId ASC, groupKey ASC)`.
2. **Grouping modes across hosts**:
   - `desktop`: Independent snapshot & cursor per host.
   - `workspace` & `project`: Host-qualified group keys (`${hostId}:${id}`, `agent-list-model.ts:221, 227`); each group paginates directly from its host's snapshot.
   - `status` & **`agent` type** (`agent-list-model.ts:231-234`): Global across hosts. Under `groupBy: 'agent'`, each host returns `{ agentTypeKey, title, totalCount, needsYouCount, unreadCount, latestAt, hasMore }`; client merges matching `agentTypeKey` groups across hosts and paginates rows using the strict refill frontier below.
3. **Strict refill frontier invariant**:
   - Per merged section/group, client tracks `{ snapshotId, buffer, cursor, hasMore, status: 'ready' | 'loading' | 'error' | 'offline' }` per host.
   - If *any* connected host has `buffer.length === 0 && hasMore === true && status === 'ready'`, the merger **MUST NOT emit a row from another host that could sort after that exhausted host's next row**; it fetches that host's next page first.
   - Only hosts with `hasMore === false`, `status === 'offline'`, or `status === 'error'` are excluded from the frontier.
4. **Complete group metadata, exact vs. provisional global totals & recovered hosts**:
   - **Complete bounded `agent`-type summary**: Under `groupBy: 'agent'`, each host's page-1 overview response includes a bounded `agentTypeSummary` array (`≤ 32` distinct types: `{ agentTypeKey, title, totalCount, needsYouCount, unreadCount, latestAt }`, fitting in ~2–3 KiB) so the client does not miss an agent-type contribution sitting below a host's overview `groups[]` cursor.
   - **Exact total (`provisional: false`)**: Every paired host in scope has a `ready` snapshot **and** group discovery is complete for that group key (either via `agentTypeSummary`, `groupBy: 'status'`, or `hasMore === false` on every host's group list).
   - **Provisional total (`provisional: true`)**: Any host in scope is `offline`, `loading`, or `error`, **or** a host's overview `groups[]` still has `hasMore === true` without a complete bounded type summary; UI renders `N+` alongside `"1 computer offline"` / `"Loading more…"` / `"<host> couldn't load · Retry"`.
   - **Recovered host**: When an offline/errored host reconnects (or succeeds on `Retry`), if near the top (< 120 pt) client opens its snapshot and recomputes the merged frontier from offset 0; if scrolled down (≥ 120 pt), client surfaces **`<host> connected · Refresh`** without jumping scroll or appending out-of-order rows.
5. **Generation guard**: Client increments a monotonic `generation` counter on any `filterHash`, `hostFilter`, or connection change, discarding late responses from older generations.

---

### 3.4 Refresh, Live Updates & Bulk Mutation Contracts

#### 3.4.1 Live Updates Without Mutating Active Snapshots

- Desktop emits `agentListChanged` / `worktreeRowsChanged` (3s floor), invalidating `agents.summary` (while Home is focused).
- When `agents.summary` reports `revision !== activeSnapshot.revision` (or `runtimeEpoch` changed):
  - Near top (< 120 pt) with only page 1 loaded **and the Agents tab showing**: silently open a fresh page-1 snapshot. A mounted but hidden Agents tab opens nothing; it compares revisions when it shows again (§7.3).
  - Scrolled down or multiple pages loaded: keep the immutable snapshot intact and display the **`List changed · Refresh`** pill.
- Pull-to-refresh opens fresh snapshots at page 1 for all connected hosts and redials offline hosts (`use-mobile-home-data.ts:231-240`).

#### 3.4.2 Bulk Mutations (`Mark all read`, `Clear finished`) & Non-Narrowing Fallback

- **Distinct predicates (never conflate `unread` with `clearable`)**:
  - **`agentActivity.markAllRead({ filter, section?, snapshotId })`**: targets all matching panes with **`unread === true`** across **all** statuses (`Needs you`, `Failed`, `Working`, `Done`, `Idle`) — **MUST NOT filter by `clearable`**!
  - **`agentActivity.clearFinished({ filter, section: 'done' | 'all', snapshotId })`**: targets only matching panes with **`clearable === true`** (and when `section === 'done'`, restricted to `Done` — never active or `Failed` rows).
- **Cutoff enforced at application time in BOTH renderer and windowless paths (preserving optional-call compatibility)**:
  - Existing `agentActivity.clear` (`src/main/runtime/rpc/methods/workspaces/agent-activity-methods.ts:116-134`) has **no** cutoff parameter today.
  - Extend `AgentPaneActivityChange` (`kind: 'clear'`) with an **optional** `upToTimestamp?: number`, plumbed directly into **both** the desktop renderer's clear handler (`runtime.applyAgentPaneActivity`) **and** the windowless fallback (`applyOrMarkWithoutWindow` / `activityClearedAtByPaneKey`).
  - When `upToTimestamp` is **omitted** (existing `agentActivity.clear` callers / older phones), both renderer and windowless paths preserve their exact prior behavior (`requestedAt = Date.now()`).
  - When `upToTimestamp` is **provided** (scoped `agentActivity.clearFinished`, set to `snapshot.capturedAt` on the host's own clock — never phone time and never handler arrival time), both paths verify at application time that each target pane's latest turn/activity timestamp is `<= upToTimestamp` before clearing (and in windowless mode, record `activityClearedAtByPaneKey[key] = Math.min(upToTimestamp, hostNow)`), guaranteeing a turn finishing in transit *after* `snapshot.capturedAt` is preserved in both renderer and headless modes.
- **Expired-snapshot selection semantics**:
  - If `snapshotId` is still retained in `AgentListSnapshotStore` (and owned/authorized), desktop resolves the exact target `paneKeys` and `upToTimestamp = snapshot.capturedAt` from that snapshot.
  - If `snapshotId` has **expired** (`not_found` / `snapshot_expired`), desktop applies **zero mutations** and returns `snapshot_expired`. The phone refreshes to a fresh snapshot, shows `"List updated before action · Try again"`, and never silently clears unseen newly-finished agents.
- **Older-desktop fallback (no silent scope narrowing)**:
  - On older desktops falling back to `worktree.ps`, the phone holds the full matching legacy catalog in `worktreeInfo[hostId].agents`.
  - `Mark all read` and `Clear finished` collect `paneKeys` over the **full matching legacy catalog** (filtered by active `query`/`unreadOnly`/`section`, matching `MobileHomeAgentsTab.tsx:85-93`) and chunk via `sendAgentActivity()` (`PANE_KEYS_PER_REQUEST = 500`, `use-agent-activity-writes.ts:10, 41`), never narrowing to the 10–25 visible sliced rows.

- **Regression scenario (Point 4a — separate predicates, renderer + windowless clear cutoff & expired snapshot)**:
  1. Host has 3 unread `Working` agents (`clearable: false`) and 20 unread `Done` agents (`clearable: true`). `agentActivity.markAllRead` marks all 23 read (never excluding the 3 active rows).
  2. User taps `Clear` on `Done` from snapshot `S1` (`capturedAt: 1000`). Agent `Z` finishes on host at `1002` while the RPC is in transit. Both the desktop renderer path and the windowless fallback enforce `upToTimestamp: 1000` at application time and leave `Z` uncleared.
  3. If `S1` expired 70s ago, `agentActivity.clearFinished({ snapshotId: S1 })` returns `snapshot_expired` with zero mutations; phone reloads page 1 and prompts `"List updated before action · Try again"`.

---

### 3.5 Integration Contracts

#### 3.5.1 Worker Visibility & `agents.listWorkers` Lineage

Preserve all three worker display modes (`mobile/src/agents/agent-list-model.ts:112-137`):
- `showWorkers: false`: desktop hides folded children (`verdict.foldedChild === true`, or `depth > 0 && !needsYou` without a verdict) and surfaces live/unfolded workers at top level.
- `showWorkers: true` under `groupBy: 'status'`: flat mode — every worker appears under its own status bucket as a top-level row.
- `showWorkers: true` under non-status groupings: coordinators carry `workerCount` without embedding `workers[]`; any worker with `needsYou` is surfaced at top level (`agent-list-model.ts:134-136`).
- **Retained child lineage**: During the atomic snapshot build (§3.2.2), desktop runs `flattenAgentRowLineage` once and stores `workerLineageByParent: ReadonlyMap<string, readonly AgentListPageRow[]>` (pre-ordered in tree order with `depth` preserved) inside the immutable `AgentsListSnapshot`. `agents.listWorkers({ snapshotId, parentPaneKey, cursor, limit: 25 })` slices directly from that retained lineage map (enforcing the 128 KiB UTF-8 cap and ownership/authority checks), returning `snapshot_expired` if the snapshot is gone rather than mixing live lineage into a historical snapshot.

#### 3.5.2 Headless Unknown-Verdict Semantics

When no desktop window has published `AgentListPublication` (`runtime-worktree-agent-rows.ts:90-91`, `agent-list-rows.ts:110-130`):
- `AgentListPageRow.unread` MUST be `undefined` (omitted), **never** `false` — no bell, no read/unread swipe actions, and `unreadOnly: true` preserves unknown-verdict rows (`agent-list-model.ts:104-110`).
- `AgentListPageRow.clearable` is `false`.
- Existing windowless fallback in `agent-activity-methods.ts:38-86` (`WINDOWLESS_ERRORS`, `applyOrMarkWithoutWindow`, `windowlessReadPatch`) is preserved unchanged (with `upToTimestamp` cutoff added for `clear`, §3.4.2).

#### 3.5.3 Freshness, Legacy Status Decay & Monotonic Read-Time TTL

- **Legacy fallback (`worktree.ps` without window verdicts, `mobile/src/agents/agent-list-rows.ts:120`)**: Because `agentDotState(agent, now)` decays active non-verdict rows into their exact legacy target states (e.g., `idle` or `unverifiable` depending on `hasLivePty`, `structuredHostOwned`, and `restoredUnconfirmed`), `<RelativeTime at={row.timeAt} />` only owns *display* age strings (`2m`, `5m`). A lightweight decay timer schedules a single wakeup at the earliest non-verdict active row's next decay boundary and triggers a list recompute only when `agentDotState(agent, now)` actually changes — preserving exact legacy decay states without stranding active rows or causing a 30s full-list re-render storm. *(PR 1 does not add this timer: it keeps today's 30 s model clock, which already decays these rows exactly, and removes the storm by taking `now` off the row props. The timer lands with PR 3's fallback path only if that clock is removed. §7.4 item 8.)*
- **Retained snapshot pages (`agents.listPage`)**: Retained pages explicitly display the **immutable historical snapshot** captured at `capturedAt` (plus bounded display-only overlays from `agents.getRows` / `pendingActivity`, §3.5.6); `agents.summary` updates counts/badges and surfaces `'List changed · Refresh'` when live state changes.
- **Read-time monotonic TTL, zero-TTL deduplication & time-derived revision visibility**:
  - When capturing a snapshot, the host records `monotonicCapturedMs = performance.now()` (or `process.hrtime.bigint()`) and each non-verdict active row's `expiresAtMonotonicMs`. On every `agents.listPage` or `agents.summary` **read**, desktop computes `freshnessTtlMs = Math.max(0, expiresAtMonotonicMs - nowMonotonicMs)` **at read time** using the monotonic clock.
  - **Time-derived revision visibility**: Desktop's `agents.summary` computes a lightweight decayed-status signature (or advances `revision` when any non-verdict row crosses its decay threshold) so time-derived state changes are visible to the client's `summary.revision !== activeSnapshot.revision` check even when no hook/PTY event fired.
  - **Zero-TTL deduplication**: Client converts `freshnessTtlMs` to a local monotonic deadline (`performance.now() + freshnessTtlMs`) and deduplicates zero-TTL invalidations per `(hostId, snapshotId, revision)` — triggering at most **one** `agents.summary` refresh for a given `(snapshotId, revision)` so a row at `freshnessTtlMs === 0` cannot spin a tight refresh loop (and only while `homeFocused`).

#### 3.5.4 `SectionList` Scroll Adapter

`useMobileHomeTabTitle` (`mobile/src/home/tabs/MobileHomeTabHeader.tsx:33-57`) currently types `scrollRef` as `ScrollViewInstance` and calls `scrollRef.current?.scrollTo({ y: offset, animated: true })` (`:38`).
- Extend `useMobileHomeTabTitle` to accept `ScrollViewInstance | SectionList<unknown, unknown>` and resolve `scrollTo` via `getScrollResponder()`:
  ```ts
  const responder = 'getScrollResponder' in node ? node.getScrollResponder() : node
  responder?.scrollTo?.({ y: offset, animated: true })
  ```
- Preserves collapsing `PageTitle` (`MobileHomeTabHeader.tsx:41-64`) and pull-to-refresh fold settling (`MobileHomeAgentsTab.tsx:196`) on `Animated.SectionList`.

#### 3.5.5 Authorization Boundaries

- All new RPCs (`agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, `agents.releaseSnapshot`, `agentActivity.markAllRead`, `agentActivity.clearFinished`, `bots.homeAgentsSnapshot`) declare `permission: 'workspace'` and are allowlisted in `EXECUTION_HOST_METHODS` (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts:15`).
- All projections enforce `supportsWorktreeVisibilitySourceDefaults(context)` (`worktree-catalog-methods.ts:35-38`).
- Every snapshot read and bulk action re-checks `ownerKey`, `runtimeEpoch`, `visibilityDefaults`, `effectiveVisibilityGeneration`, and current caller authorization (§3.2.2).

#### 3.5.6 Optimistic Write Recovery, Targeted Rereads & Display Overlays vs. Immutable Order

Preserve `useAgentActivityWrites` (`mobile/src/agents/use-agent-activity-writes.ts:68-144`) token-scoped `pendingActivity` overlay, with **generation-fenced targeted rereads** for rows on any page:
- **Display overlays vs. immutable membership/order**:
  - `pendingActivity` and `agents.getRows` patches apply **display-only overlays** (`unread`, `dotState`, `preview`, `cleared`/`removed` visual hiding, `syncUncertain`) on top of the retained snapshot's rows **without** mutating the immutable snapshot's offset indices, group membership, or sort order. Structural re-sorting happens only on refresh to a new snapshot.
- **Single-row `setRead` / `clear` recovery**:
  1. Apply optimistic overlay under `(hostId, token)` (`tokenRef.current += 1`).
  2. On success, failure, or timeout/partial write: call **`agents.getRows({ paneKeys })`** (chunked ≤ 50 keys/request, looping over `unpackedPaneKeys` if budget-truncated, ≤ 64 KiB/reply). The response carries `{ runtimeEpoch, revision, results, unpackedPaneKeys? }`, where each entry is an explicit union: `{ kind: 'row', row }`, `{ kind: 'cleared', paneKey }`, `{ kind: 'removed', paneKey }`, or `{ kind: 'error', paneKey, code }`.
  3. **Cross-epoch revision fencing**: Client tracks `lastAppliedByPaneKey[hostId:paneKey] = { runtimeEpoch, revision }`, resetting all entries for `hostId` whenever `runtimeEpoch` changes (or on reconnect with a new epoch) so an old-epoch `revision: 100` can never reject a new-epoch `revision: 2`. Within the same `runtimeEpoch`, a slow earlier reply (`reply.revision < last.revision`) is discarded so it never overwrites a newer confirmed result.
  4. **Token & generation isolation on both success AND failure (whole-RPC or per-key)**:
     - On success: after observers receive the fenced patch (`notifyManager.schedule`), clear only `pending` entries where `entry.token === token` — preserving any overlapping newer write (`token2 > token1`) on the same `paneKey`.
     - On whole-RPC `agents.getRows` failure OR per-key `{ kind: 'error' }`: clear **only** `pending` entries matching `entry.token === token` (never clearing a newer `token2 > token` on the same `paneKey`), and mark `syncUncertain: true` on `paneKey` **only if** no newer active token or newer fenced `(runtimeEpoch, revision)` exists for `paneKey`. Thus an earlier failed read can never clear or overwrite a later optimistic write or newer confirmed result (`use-agent-activity-writes.ts:99-104`).
- **Scoped bulk `markAllRead` / `clearFinished`**: Apply bulk optimistic overlay; on settle (success or failure), invalidate the active snapshot and open a fresh page-1 snapshot + `agents.summary` before clearing the bulk token.

- **Regression scenario (Points 4b & 5 — fenced page-4 reread, failed reread, monotonic TTL & legacy decay)**:
  1. User swipes `Mark read` on row `R` on page 4 (token 1, slow) then `Mark unread` on `R` (token 2, fast, confirms at `revision: 22`). When token 1's reread lands late at `revision: 21`, revision fencing discards it so `R` stays unread.
  2. If `agents.getRows([R])` fails offline after a timed-out write, `R` drops the optimistic overlay and displays `syncUncertain: true` until reconnect.
  3. On legacy fallback (`worktree.ps`, headless), an active row whose `updatedAt` crosses the idle threshold decays to `idle` at its scheduled decay boundary instead of staying stranded as `working`.
  4. On `agents.listPage`, reading page 2 20s after snapshot capture returns `freshnessTtlMs` reduced by those 20s via monotonic clock (immune to a wall-clock NTP jump).

---

### 3.6 Compatibility & Preview Safety

#### 3.6.1 Released-Phone Compatibility & Directive-Safe Preview Derivation

**No blanket raw-field truncation on legacy `worktree.ps`**:
- Upstream field bounds already exist in `src/shared/agent-status/contracts/agent-status-field-normalization.ts:8-10, 40` and `src/shared/agent-status/contracts/agent-status-types.ts:225, 325-332`:
  - `prompt`: already bounded at **200 chars** (`AGENT_STATUS_MAX_FIELD_LENGTH`).
  - `toolInput`: already bounded at **160 chars** (`AGENT_STATUS_TOOL_INPUT_MAX_LENGTH`).
  - `lastAssistantMessage`: bounded at **8,000 chars** (`AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH`) and explicitly **not** truncated like `toolInput` (`agent-status-types.ts:163`).
- Raw-truncating `lastAssistantMessage` in `worktree.ps` would break released phones via mid-directive slicing (`withoutNativeChatVisualDirectiveLines()`, `mobile/src/agents/agent-list-row-text.ts:31-34`, `src/shared/native-chat/visuals/native-chat-visual-directive.ts:1-13, 112-148`) and broken suffix-only search (`agentListEntryMatches()`, `agent-list-row-text.ts:58-70`).
- **Solution**:
  - **Released phones**: Keep all legacy `worktree.ps` raw fields intact.
  - **New apps (`agents.listPage`)**: Desktop derives `preview` by running `withoutNativeChatVisualDirectiveLines()` and `formatAgentToolPreviewLine()` **before** surrogate-safe truncation (`truncatePreservingSurrogates`, ≤ 200 chars).
  - **Suffix search preserved**: Server-side `agents.listPage({ query })` matches against the **full untruncated** `lastAssistantMessage` (plus `title`, `workspaceName`, `branch`, `repo`, `agentType`, `prompt`).

- **Regression scenario (real visual-directive grammar & suffix search)**:
  1. An agent's `lastAssistantMessage` is 600 chars: 210 chars of prose, a newline, a whole-line visual directive using the real parser grammar (`native-chat-visual-directive.ts:1, 7`):
     ```
     ::orca-visual{file="perf.html" title="Latency"}
     ```
     a newline, and a concluding sentence ending with `"ticket-9981"` at chars 580–600.
  2. On a **released phone** (`worktree.ps`): `lastAssistantMessage` arrives intact; `withoutNativeChatVisualDirectiveLines` strips `::orca-visual{...}` and searching `"ticket-9981"` matches.
  3. On a **new phone** (`agents.listPage`): `preview` arrives stripped of `::orca-visual{...}` and surrogate-safe truncated to ≤ 200 chars, and `agents.listPage({ query: 'ticket-9981' })` matches server-side.

#### 3.6.2 Older-Host Fallback, Authorization Denial & Reconnect Capability Reset

- **Established missing-method allowlist refusal vs. managed-auth / authorization denial**:
  - Per `src/main/runtime/rpc/callers/rpc-caller-scope.ts:24-36`, older hosts check `MOBILE_RPC_METHOD_ALLOWLIST.has(methodName)` before dispatch and return `code: 'forbidden'` with `message: "Method 'agents.listPage' is not available to mobile clients"` (or `code: 'method_not_found'`).
  - However, `src/main/runtime/rpc/dispatch/managed-auth-rpc-fence.ts:17-44` **also** returns `code: 'forbidden'` for organization sign-in / policy lockouts, and `mobile/src/transport/rpc/mobile-method-unavailable.ts:1-10` broadly matches any `code === 'forbidden'`.
  - Therefore, **before** using the broad `forbidden` helper, the Agents paging client checks for the specific missing-method allowlist refusal: fall back to independently permissioned legacy `worktree.ps` **only** when `code === 'method_not_found'` OR `(code === 'forbidden' && message?.includes('not available to mobile clients'))`.
  - Managed-auth sign-in/policy lockouts (`managedAuthRpcFence`), pairing-grant denials (`"needs the ... permission"`), and `unauthorized`/`unauthenticated`/`device_revoked` errors surface as explicit auth/policy errors and never trigger silent fallback.
- **Capability reset on reconnect (even without a new `runtimeEpoch`)**:
  - Capability flags (`desktopSupportsAgentPaging`, `desktopSupportsBotsSnapshot`) reset on **every host reconnect / connection-state transition to `connected`** (matching `bridge-client-reply-in-parts.ts:121-123` `connectionChanged()`), **as well as** on `runtimeEpoch` change — ensuring an older host that never sends `runtimeEpoch` is re-probed immediately after an upgrade and reconnect.
- When falling back on an older desktop, the client uses PR 1's virtualized `Animated.SectionList` + collapsible groups + client slicing while keeping bulk actions scoped to the full matching legacy catalog (§3.4.2).

- **Regression scenario (Point 1 — allowlist `forbidden` fallback, managed-auth denial & reconnect reset)**:
  1. Older desktop refuses `agents.listPage` with `{ code: 'forbidden', message: "Method 'agents.listPage' is not available to mobile clients" }`. Client matches the specific missing-method allowlist refusal, caches fallback for this connection, and renders the Agents tab cleanly via independently permissioned `worktree.ps` + PR 1 virtualization.
  2. Desktop upgrades in place and phone reconnects (even though the older host never sent `runtimeEpoch`): reconnect resets `desktopSupportsAgentPaging`, phone re-probes `agents.listPage`, and switches to server-side pagination automatically.
  3. A phone blocked by `managedAuthRpcFence` (`code: 'forbidden'`, sign-in/policy message) or a revoked device (`unauthorized` / `device_revoked` / pairing-grant denial) receives an explicit auth/policy error and never silently falls back to `worktree.ps`.

---

### 3.7 Alternatives Considered & Recommendation

| Option | Mechanism | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **Alt A: Client-only virtualization + slicing (PR 1 alone)** | Keep `worktree.ps` as-is; swap `ScrollView` → `SectionList` + collapsible groups + client `"Show more"`. | Zero protocol risk; fixes render/memory jank immediately (~450–550 LOC); works on all desktop versions. | Does **not** fix ~10–11 MB initial download, ~1.3 MB/3s delta amplification on the 940-agent workspace, high parse heap, or >4 MiB failures on delegated paired hosts. |
| **Alt B: Shared-slot retention inside `RuntimeRpcStagedReplies`** | Store typed agent snapshots directly in `RuntimeRpcStagedReplies`'s 4-slot / 128 MiB pool. | Zero new store class. | Agent-list snapshots can displace active hosted `rpc.callInParts` workspace-list reads (and vice versa) under the shared 4-slot cap. |
| **Recommended: PR 1 client virtualization first, then dedicated `AgentListSnapshotStore` sharing PR #56671's lifecycle helpers (PR 2–4)** | Ship PR 1 independently; then add isolated `AgentListSnapshotStore` (4 `'agents-list'` + 2 `'bots-home'` slots/owner, 16/64 MiB caps, 60s idle expiry, socket-close release) + per-endpoint UTF-8 budgets + `'List changed · Refresh'` via `agents.summary`. | Isolates hosted `callInParts` from agent snapshots while reusing proven lifecycle helpers; complete deterministic traversal while retained & authorized; single ≤ 256 KiB frames over relays for delegated phones; PR 1 delivers immediate render relief with zero protocol risk. | Snapshots expire after 60s idle or under 64 MiB pressure (restarting cleanly at page 1 once); requires `bots.homeAgentsSnapshot` before `omitAgents: true` can shrink `worktree.ps`. |

---

## 4. Failure Modes & Mitigations Summary

| Failure mode | Mitigation |
| :--- | :--- |
| **1. Moving keys & section migration** | Atomic immutable snapshot in `AgentListSnapshotStore` guarantees complete, gap-free, duplicate-free offset traversal while retained and authorized; `agents.summary` surfaces `'List changed · Refresh'` when live `revision` advances (§3.2.2). |
| **2. Snapshot expiry / eviction / reconnect / budget refusal** | `snapshot_expired` / `not_found` discards the old chain and restarts at page 1 once with `"List refreshed from latest state"`; `snapshot_budget_exceeded` never evicts another device and surfaces `"Host busy · Retry"` (§3.2.2). |
| **3. Paired host offline / recovered host** | Per-host snapshots; offline/errored host marks global totals `provisional: true` (`N+`) + inline `Offline`/`Retry`; reconnecting mid-scroll surfaces `"<host> connected · Refresh"` (§3.3.3). |
| **4. Very large workspace (940 agents) & oversized rows** | 5-row preview + `Show 25 more` + `Search inside <workspace>`; `Idle` collapsed; strict per-endpoint UTF-8 full-envelope budgets with `reducedProjection: true` or `row_exceeds_page_budget` — works in single frames on delegated phones (§3.2.5). |
| **5. Partial / overlapping writes & expired-snapshot bulk actions** | `markAllRead` targets `unread === true` (never `clearable`); `clearFinished` enforces `snapshot.capturedAt` cutoff in both renderer and windowless paths and refuses expired snapshots; single-row writes reconcile via revision-fenced, chunked `agents.getRows` preserving overlapping tokens (§3.4.2, §3.5.6). |

---

## 5. HTML Mockup

Interactive static HTML mockup (invented data only, dark-mode Orca mobile palette from `mobile/src/theme/mobile-theme.ts:8-119`, zero external network loads):

- **Path**: `docs/mobile-agents-pagination-mockup.html`
- **UX rules enforced**: No leading left chevrons before row or section labels (titles flush-left, chevrons trailing right); no zig-zag right-heavy second rows (stacked lines share the same left rail; balanced pagination footers).
- **Numbers**: the mockup's first slices follow §7.2 (Done 10, Idle opens to 25, search 25). Its row counts for Needs you, Failed and Working are illustrative.
- **No UX changes required for D4/D5 revision**: All D4/D5 repairs are visibility-generation, incremental construction, cross-epoch fencing, group-metadata, and integration-control contracts; the visual layout and interactive flows remain unchanged.

---

## 6. Restructured PR Split & Updated Size Estimate

Total estimated scope: **~1,900–2,450 changed lines across ~28–36 files**, split into **4 PRs** with **client virtualization first and completely independent** (zero protocol risk):

| PR | Ships with | Est. LOC | Est. files | Scope |
| :--- | :--- | :---: | :---: | :--- |
| **PR 1: Mobile virtualized `SectionList` + scroll adapter + collapsible groups** | App release (independent) | ~550–650 (+ ~250–300 test) | 9–10 | Replace `ScrollView` with `Animated.SectionList` in `MobileHomeAgentsTab.tsx`; extend `useMobileHomeTabTitle` with `SectionList` `getScrollResponder()` scroll adapter; collapsible group headers; per-section `"Show more"` client slicing in the §7 load order; `<RelativeTime>` leaf; preserve full-catalog bulk action scope on existing `worktree.ps` data. Fixes render cost immediately with zero protocol risk. **Exact build spec: §8.** |
| **PR 2: Desktop `AgentListSnapshotStore` + snapshot paging RPCs** | Desktop | ~550–700 | 8–10 | Extract shared lifecycle/budget helpers from `RuntimeRpcStagedReplies`; add dedicated `AgentListSnapshotStore` (isolated `'agents-list'`/`'bots-home'` kinds, `ownerKey` + local-owner + current-authority + `effectiveVisibilityGeneration` checks, 16/64 MiB caps with incremental reservation, `snapshot_budget_exceeded` refusal, abort/release/socket-close); add `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, `agents.releaseSnapshot` with per-endpoint UTF-8 budgets, read-time monotonic `freshnessTtlMs`, directive-safe `preview`, and synchronous unfiltered-input visibility capture with fail-closed single reacquire (`visibility_changed_during_capture`); add scoped `agentActivity.markAllRead` (`unread === true`) & `clearFinished` (`upToTimestamp` cutoff in both renderer and windowless paths); `EXECUTION_HOST_METHODS` allowlist + contract tests (including a contract test that pauses the async capture boundary, hides one workspace and unhides another, and asserts fail-closed reacquire and second-change error). Leaves legacy `worktree.ps` untouched. |
| **PR 3: Mobile snapshot-paging integration, k-way merge & fallback** | App release | ~520–680 | 8–10 | Wire `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, `agents.releaseSnapshot`; cross-host k-way merge with strict refill frontier, exact vs. provisional totals & global `agent`-type grouping; `'List changed · Refresh'` pill + single non-appending page-1 restart on `snapshot_expired`; display overlays vs. immutable order; revision-fenced chunked `agents.getRows` reconciliation preserving overlapping-write tokens & `syncUncertain`; `isMobileMethodUnavailableError` fallback vs. auth-denial error + reconnect capability reset. |
| **PR 4: Bounded `bots.homeAgentsSnapshot` + `worktree.ps({ omitAgents: true })`** | Desktop + App follow-up | ~380–520 | 6–8 | Ship bounded/paginated `bots.homeAgentsSnapshot` (≤ 256 KiB UTF-8/frame, `'bots-home'` entry kind in `AgentListSnapshotStore`); migrate Home Bots with complete-or-explicitly-partial assembly; enable `worktree.ps({ omitAgents: true })` with separate `WorktreeCatalogRowHashes` slot on desktop and `agentsOmitted: true` cache discriminator (keeping `cachedHostWorktrees()` safe) only when host advertises all required capabilities. |
| **Total** | 1 Independent App + 1 Desktop + 1 App + 1 Follow-up | **~1,900–2,450** | **~28–36** | Every PR stays ~380–700 lines and is independently shippable and revertible. |

---

## 7. Load order (final)

**Final.** This section decides what the Agents tab loads first. It was checked against the code the tab runs today (`mobile/src/agents/agent-list-model.ts`, `agent-list-rows.ts`, `MobileAgentListRows.tsx`, `mobile/src/home/tabs/MobileHomeAgentsTab.tsx`, `mobile/src/home/use-mobile-home-data.ts`, `src/shared/agent-status/presentation/agent-list-status.ts`). No correctness bug was found in the snapshot store or consistency design (§3.2.2, §3.4, §3.5.6); those are unchanged.

### 7.1 The rule

> Rows reach the screen in this order: **Needs you, then Failed, then Working, then Done, then Idle.** Inside Needs you, Failed and Working, rows keep the desktop's status order and are newest first within a status. Inside Done and Idle they are newest first only. "Newest" is the row's `sortAt`: the desktop's latest-activity time for that agent, or its state-start time when the desktop gave no verdict. Ties break by computer id, then pane key. Computers get no turns and no quotas: every connected computer's rows merge into one list by that key. A computer that is not connected claims no status, so its last-seen rows sit in their own section under Idle. Every list is cut to a fixed first slice: Needs you 25; Failed, Working, Done and each last-seen computer 10; Idle 0 (collapsed); a group that starts open 5. One tap adds one page of 25. Nothing under a cut, inside a collapsed section or group, or under a coordinator is loaded until the user asks. Search replaces the sections with one flat list in the same order, Idle included, 25 at a time.

Sort keys, as the code and the wire both use them:

| Status (`AgentListStatus`) | Section | Sort rank |
| :--- | :--- | :---: |
| `waiting`, `blocked`, `permission` | Needs you | 0, 1, 2 |
| `failed`, `unconfirmed` | Failed | 3, 4 |
| `working`, `monitoring` | Working | 5, 6 |
| `interrupted`, `unverifiable`, `done` | Done | 9, 9, 9 |
| `idle` | Idle | 10 |

- **Row order**: `(sortRank ASC, sortAt DESC, hostId ASC, paneKey ASC)`, in every view and in search.
- **Group order** (Workspace, Project, Agent): `(hasNeedsYou DESC, latestAt DESC, hostId ASC, groupKey ASC)`. The Computer view keeps Home's computer order.
- Sort rank equals `AGENT_LIST_STATUS_RANK` except that `interrupted` (7) and `unverifiable` (8) take `done`'s rank (9). Section membership is unchanged from `agentStatusGroup()`.

A reviewer can test the rule with five checks: (1) the first Status screen never holds more than 55 rows from connected computers (plus 10 per computer that is not connected), whatever the catalog size; (2) an agent that finished a minute ago is the first Done row even when older interrupted or no-recent-update rows exist; (3) two computers' rows alternate by time inside one section instead of forming per-computer blocks; (4) the 940-agent workspace never adds more than 25 rows per tap in any view; (5) no Idle row is mounted (PR 1) or fetched (PR 3) before Idle is tapped or a search is typed.

### 7.2 First screen

A phone shows about 8 rows. **Status view (default)**, top to bottom:

| # | Section | Starts | First rows | More |
| :-: | :--- | :--- | :---: | :--- |
| 1 | Needs you | open | 25 | `Show 25 more · N remaining` |
| 2 | Failed | open | 10 | same |
| 3 | Working | open | 10 | same |
| 4 | Done | open | 10 | same; header keeps `Clear` |
| 5 | Idle | collapsed, header shows the count | 0 | tap opens 25, then `Show 25 more` |
| 6 | Each computer that is not connected | open, header shows `Offline · seen …` | 10 | `Show 25 more` (only rows the phone already holds) |

Empty sections are not drawn. Headers show the section's full count, not the loaded count. A footer with 25 or fewer rows left reads `Show N more`.

**Workspace, Project, Agent and Computer views**: the first 20 groups in group order, then `Show 20 more <groups> · N remaining`. The first 3 groups start open with 5 rows each and `Show 25 more`; every other group starts collapsed, its header showing the agent count and how many need you. Which 3 start open is fixed when the view opens (first data, a change of grouping or filter, pull to refresh) and does not move as live data reorders groups. A group the user opens shows one page of 25. A coordinator's workers stay behind its toggle and open 25 at a time.

**The 940-agent workspace**: in Status view its agents are ordinary rows, so it adds at most its share of the 55. In Workspace view it is one group of its top-level agents (workers stay under their coordinator): 5 rows if it is among the first three, a header otherwise, and 25 rows per tap. A coordinator there with hundreds of workers opens 25 at a time. Search is the fast path into it: the workspace name is a search field, so typing it lists that workspace's agents in rule order.

**Search**: after 250 ms without typing, sections and collapse state are set aside for one flat list of matches in row order. Idle and last-seen rows are included and sort last. 25 rows first, the next 25 when the end of the list is reached. Clearing the search restores the grouped view as it was.

**Unread only** and **Workers** filter the rows first; the same slices then apply to what is left.

### 7.3 What loads when

"Load" means *handed to the list* in PR 1, where every row is already on the phone, and *fetched from the computer* once paging ships.

| Moment | PR 1 (phone only) | PR 2–4 (paged) |
| :--- | :--- | :--- |
| **Home open, Agents tab not showing** | Nothing new. Home's `worktree.ps` read is unchanged. The tab mounts on first visit, as today. | `agents.summary` per computer only: counts plus the first 3 active rows Feed draws. No `agents.listPage`. |
| **Agents tab first shown** | Sort all rows once, hand the list the §7.2 first slices: at most 55 rows in Status view (plus 10 per computer that is not connected), at most 15 in a grouped view. The list is virtualized on top of that. | Headers and counts paint at once from the summary Home already holds. Then one `agents.listPage({ groupBy })` per connected computer in scope, in parallel: Status returns totals plus previews of 25 / 10 / 10 / 10 and Idle's count only (≤ 55 rows, about 25 KB per computer, estimated). A grouped view returns 20 group headers and 5-row previews for the first 3 groups (≤ 15 rows). The phone merges computers by the wire key and shows the first slice of the merge; the rest stay buffered. |
| **`Show 25 more`** | 25 more rows of that section from memory. | Served from buffered rows first; otherwise one page of 25 from the computer whose buffer ran out (refill frontier, §3.3.3). |
| **Idle tapped, group opened, workers toggled, `Show 20 more` groups** | From memory, one page. | One request each, against the same retained snapshot (`groupKey` page, `agents.listWorkers`, next group page). |
| **Search typed** | Local filter over the rows in memory, 250 ms debounce. | One flat `agents.listPage({ query })` per computer per settled query, 25 rows; the earlier search snapshot is released. |
| **Never, unless asked** | Mounting Idle rows, rows of collapsed groups, workers, rows past a slice. | Fetching any of those; groups past the first 20; message and prompt bodies beyond the 200-char preview (the full conversation loads only when an agent is opened); computers outside the picked computer filter; computers that are not connected (their section shows only rows the phone already holds); any list page while the Agents tab is hidden. |

Until PR 4 turns on `omitAgents`, Home's `worktree.ps` still carries every agent. From PR 3 the Agents tab must not draw from it on a computer that supports paging; it is only the fallback for older computers (§3.6.2).

If a merged group is open but one computer sent no preview for it (possible in the Agent view, where groups span computers), the refill frontier already requires that computer's first page before any row is shown, so the merged preview stays exact at the cost of one more request.

### 7.4 What this changes in the accepted design, and why

Each is the smallest change that makes the design agree with the rule. Superseded lines are marked where they stand.

1. **Status slices now total 55, not 75.** §3.3.1 gave 25 / 15 / 25 / 10 while §3.2.5 capped previews at 60 per reply, so the design contradicted itself. Failed and Working drop to 10. With the old slices full, Done's header also sat 65 rows down, about eight screens.
2. **Done is newest first.** Today's comparator sorts by exact status rank first, so every `interrupted` and `unverifiable` row sits above every `done` row. Uncapped that was harmless. Under a 10-row cut it would hide the agent that just finished behind stale rows. The sort rank table above fixes it; the wire `statusRank` carries the sort rank, so the merge comparator is untouched.
3. **Rows inside a group are in rule order, not newest first.** Today `buildAgentList` sorts Workspace, Project, Agent and Computer groups by time alone. The paged wire order is already rank first (§3.3.3). PR 1 adopts it, so a 5-row preview contains the rows its header counts as needing you, and PR 3 reorders nothing.
4. **`previewLimit` could not express the slices.** One number cannot mean 25 / 10 / 10 / 10, and 20 groups × 5 previews is 100 rows. The Status table is now fixed on the host, and `previewGroups` (default 3, max 12) says how many leading groups carry previews.
5. **Groups page by an explicit row, not `onEndReached`.** Collapsed headers are short, so twenty of them barely fill a screen and end-reached would chain page after page. The mockup already showed the explicit row.
6. **`agents.summary` returns 3 preview rows by default, not 10.** Feed draws 3 (`ACTIVE_ROWS_SHOWN`), and this is the most often polled reply. `previewLimit` (max 10) lets a later layout ask for more.
7. **A hidden Agents tab fetches nothing.** The silent page-1 reopen in §3.4.1 now requires the tab to be showing.
8. **Two items leave PR 1.** The decay-boundary timer: PR 1 keeps today's 30 s model clock, which already decays rows exactly, and removes the re-render storm by taking `now` off the row props. `Search inside <workspace>`: it needs a scoped-search state the search bar does not have, and maps directly onto `groupKey` + `query` in PR 3; until then the workspace name is searchable.
9. **Gaps filled, nothing contradicted**: last-seen computers get a 10-row slice (today they draw every row); the three default-open groups are latched; PR 1 gains the `hostId`, `paneKey` tie-breaks; a user-opened section, group or worker list is one page of 25.

---

## 8. PR 1 build spec

Phone only. No RPC, protocol, desktop, or cache change. Branch from `main`; this document is the contract and §7 is the behavior.

### 8.1 Files

| File | Change |
| :--- | :--- |
| `mobile/src/agents/agent-list-rows.ts` | Add `agentListSortRank(state)` (§7.1 table). `byStatusThenRecent` becomes `(sortRank, timeAt DESC, hostId, key)`. Feed's `selectAgentsNeedingYou` and `selectActiveAgents` keep using it; their order is unchanged apart from deterministic ties. |
| `mobile/src/agents/agent-list-model.ts` | Group sections (`workspace`, `project`, `agent`, `desktop`) sort rows with `byStatusThenRecent` instead of `newestFirst`. Group order gains the `hostId`, `key` tie-breaks. Idle becomes its own section (`kind: 'idle'`, rows in `rows`) instead of `idleRows` on the last section. With a query, return one section `kind: 'search'` holding every match in row order, in every grouping, with the Status view's `footer` and `nameDesktop`. `agentListRowsIn` keeps returning every row. |
| `mobile/src/agents/agent-list-window.ts` (new, pure) | The slice rule. Constants `NEEDS_YOU_FIRST = 25`, `SECTION_FIRST = 10`, `GROUP_FIRST = 5`, `GROUPS_OPEN_FIRST = 3`, `GROUPS_PER_PAGE = 20`, `AGENT_LIST_PAGE = 25`. `buildAgentListWindow(sections, state)` returns the `SectionList` sections: per section `{ key, section, open, total, needsYou, data, remaining }`, plus `groupsRemaining`. `data` holds only the rows to hand over: the slice, plus each open coordinator's first 25 workers and a `workers-more` item when more remain. `state` is `{ groupBy, searching, shown, groupsShown, workersShown, openByDefault, toggled }`. |
| `mobile/src/agents/MobileAgentSectionList.tsx` (new) | Presentational `Animated.SectionList`: pressable section headers (title flush left, count, trailing chevron, `accessibilityState.expanded`; Done keeps `Clear`; an offline computer keeps its `Offline · seen …` aside), row cells, `Show N more` footers, the `Show 20 more <groups>` list footer. Props follow `host-workspace-list.tsx:326`: `initialNumToRender={12}`, `maxToRenderPerBatch={12}`, `windowSize={7}`, `removeClippedSubviews` on Android, `stickySectionHeadersEnabled={false}`, `keyboardShouldPersistTaps="handled"`, `keyboardDismissMode="on-drag"`, `ItemSeparatorComponent`, `onEndReached` used only in search. The card look is kept by rounding each section's first and last cell. |
| `mobile/src/agents/MobileAgentListRows.tsx` | Export the memoized `MobileAgentListRow`. Remove its `now` prop: the visible age comes from the leaf below, and the accessibility label computes its age at render. Remove the idle fold (the tab was its only user). `MobileAgentListRows` stays for Feed's Active strip. |
| `mobile/src/agents/presentation/AgentRelativeTime.tsx` (new) | `<AgentRelativeTime at />`: a `Text` leaf on `useNow(30_000)` and `formatTimeAgo`. |
| `mobile/src/home/tabs/MobileHomeAgentsTab.tsx` | Replace the `ScrollView` and section map with `MobileAgentSectionList`; the page title becomes `ListHeaderComponent` and the empty states `ListEmptyComponent`, so pull to refresh and the title fold keep working when the list is empty. Hold the window state. Debounce the query used for filtering by 250 ms (the field itself stays immediate). `Mark all read`, `Clear finished` and Done's `Clear` keep acting on every row of `buildAgentList`'s full sections, never on the slice. Done's `Clear` keeps today's reach: clearable rows in Done and in Idle, which today's Done section carries as its fold. |
| `mobile/src/home/tabs/MobileHomeTabHeader.tsx` | `useMobileHomeTabTitle` accepts a `ScrollView` or a `SectionList` ref and scrolls through `getScrollResponder()` (§3.5.4). The four other tabs that use it are untouched. |
| `mobile/src/home/MobileHomeActiveAgents.tsx` | Drop the `now` pass-through if the row no longer takes it. No behavior change. |

### 8.2 Behavior

1. Everything in §7.1 and §7.2, with exactly those numbers.
2. **Open and closed state** lives in the existing session disclosure cache (`agent-child-disclosure.ts`, bounded at 512 keys). A key records "toggled away from its default", so `open = defaultOpen !== isDisclosureOpen('agents:section:<groupBy>:<sectionKey>')`. Idle keeps its key `agents:idle:<groupBy>`. Worker toggles keep `agents:workers:<rowKey>`.
3. **Shown counts** (`shown`, `groupsShown`, `workersShown`) are component state. They reset to the first slices when grouping, Unread only, Workers, the computer filter or the search text changes, and on pull to refresh. Open and closed state survives those.
4. **Default-open groups** are latched: the keys of the first 3 groups are captured when a grouped view first has data and recaptured on the same events as item 3. Live reordering never opens or closes a group by itself.
5. **Live data** keeps arriving every few seconds as today. A section's slice is always its first N rows in current order, so rows may enter or leave a slice as states change.
6. **Clock**: `data.agentList.now` keeps ticking every 30 s and still drives decay in the model. Rows no longer receive `now`, so a tick re-renders only the age leaves.
7. **Unchanged**: row visuals, swipe and long-press actions, the offline alert, the filter sheet and its stored preferences, the computer picker, every empty and loading state, bulk action scope, Feed, the badge, Bots, the computer cards.
8. Strings go through `t()` with English defaults, as the file does today. No leading chevrons; stacked lines share the left rail.

### 8.3 Tests

The repo keeps tests to costly silent regressions and allows work-counting only in perf contracts. PR 1 commits three things:

1. **`mobile/src/agents/agent-list-window.test.ts`**: the load-order invariant, hardcoded, on invented data at owner scale. Fixture (`mobile/src/agents/test-support/large-agent-list-fixture.ts`, invented names only): three connected computers.

   | Computer | Needs you | Failed | Working | Done | Idle | Total |
   | :--- | :-: | :-: | :-: | :-: | :-: | :-: |
   | `mac` (4,000 workspaces, one holding 940 agents) | 30 | 20 | 150 | 700 (60 `interrupted`, 140 `unverifiable`, 500 `done`) | 2,050 | 2,950 |
   | `air` | 4 | 2 | 10 | 14 | 10 | 40 |
   | `server` | 2 | 3 | 25 | 30 | 20 | 80 |
   | **All** | **36** | **25** | **185** | **744** | **2,080** | **3,070** |

   The 940-agent workspace holds 1 needs-you, 2 failed, 20 working, 117 done and 800 idle agents. Its needs-you agent is a coordinator and 300 of the idle agents are that coordinator's workers, so the workspace has 640 top-level rows. It has the newest activity among the workspaces that need you. Timestamps are deterministic and interleave across computers; the newest `done` row is newer than every `interrupted` and `unverifiable` row. Assert:
   - Status view: sections are Needs you, Failed, Working, Done, Idle in that order with 25, 10, 10, 10 and 0 rows (55 in all); totals 36, 25, 185, 744, 2,080; remaining 11, 15, 175, 734.
   - Every slice is in §7.1 row order; the first Done row is a `done` row; Needs you holds rows from more than one computer, interleaved by time.
   - `Show more` on Done yields 35 rows and 709 remaining; opening Idle yields 25.
   - Workspace view: 20 groups, only the first 3 open, none showing more than 5 rows; the 940-agent workspace is first and shows its needs-you coordinator, then 2 failed, then 2 working, with 635 remaining; opening the coordinator hands over 25 of its 300 workers; `Show 20 more` yields 40 groups.
   - Search for that workspace's name: one flat section, 25 rows, total 940, no idle row before a non-idle one.
   - `agentListRowsIn` over the full sections still returns all 3,070 rows.
2. **`mobile/src/agents/MobileAgentSectionList.performance.test.tsx`**: the large-list render test, written as a perf contract (`docs/agents-md-refs/test-antipatterns.md#perf-contracts`). Same fixture, `react-test-renderer`, `react-native` mocked as in `mobile/src/bots/MobileBotChatRows.test.tsx` with a `SectionList` stand-in that renders every item it is handed, so the count measures what this code hands over and not the library's windowing. Assert, with fake clocks: the first render mounts exactly 55 agent rows; `Show 25 more` on Done mounts 80; a 30 s tick re-renders 0 agent rows. Its comment names this PR and it must fail when the tab is reverted to mapping every row.
3. **`mobile/src/agents/agent-list-model.test.ts`**: update the one existing case for the Done order and the separate Idle section. Do not add cases for copy, taps or wiring.

Proof in the PR: a recording of the tab on a simulator or device at the largest catalog the builder can connect to, showing first open, `Show 25 more`, Idle, a grouped view and search. Run `pnpm check:changed` once before pushing.

### 8.4 Out of scope for PR 1

- Any RPC, desktop, relay or `worktree.ps` change. The ~10–11 MB first read and the per-change resend of the 940-agent workspace remain until PR 3 and PR 4.
- Snapshot paging, cross-computer refill frontier, `List changed · Refresh`, skeleton and per-section retry states (PR 3).
- `Search inside <workspace>` and the decay-boundary timer (§7.4 item 8).
- Feed, badge, Bots and computer-card behavior; the desktop's own Agents list order.
- Remembering open/closed state or shown counts across app launches.
- New row visuals, new filters, new settings.
