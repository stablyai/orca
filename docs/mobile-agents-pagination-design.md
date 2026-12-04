# Design: Mobile Agents Tab — Server-Side Pagination & Virtualized Grouped Lists

**Status:** Proposal (source-only design, revised for D2 review)  
**Author:** Design task (`task_66fb0747549d` / D1 `task_d08164f00857` / D2 `task_76bb8e7987c6`)  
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
| **Mobile UI Virtualization (PR 1 — independent)** | **App Store / Play Store release** | Replaces `ScrollView` in `MobileHomeAgentsTab.tsx` with virtualized `Animated.SectionList` + `useMobileHomeTabTitle` scroll adapter (§3.5.4), collapsible group headers, per-section `"Show more"` client slicing, and `<RelativeTime>` leaf on existing `worktree.ps` data. Fixes render cost immediately with zero protocol risk. |
| **Desktop Snapshot Paging RPCs (PR 2)** | **Desktop release** | Extends `RuntimeRpcStagedReplies` (`src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts`, PR #56671) to retain bounded, immutable `AgentsListSnapshot` projections; adds `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, and scoped `agentActivity.markAllRead` / `clearFinished`, allowlisted in `EXECUTION_HOST_METHODS`. Leaves legacy `worktree.ps` intact. |
| **Mobile Paging Integration (PR 3)** | **App Store / Play Store release** | Wires `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, cross-host k-way merge with refill frontier, `'List changed · Refresh'` pill, single automatic restart on `snapshot_expired`, and fallback to PR 1 on older desktops. |
| **Home Bots Snapshot + `omitAgents` (PR 4)** | **Desktop + App follow-up** | Adds bounded/paginated `bots.homeAgentsSnapshot`, migrates Home Bots to it, and only then enables `worktree.ps({ omitAgents: true })` with distinct cache discrimination (`agentsOmitted: true`). |

### 3.2 Bounded, Retained, Immutable Snapshot Paging (`agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`)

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
  /** Per-group inline preview cap in overview mode (default 5 for workspace/project/agent, 10-25 for status; max 25) */
  previewLimit?: number
}
```

**Compact row DTO (`AgentListPageRow`, estimated ~350–450 bytes vs. ~1,400 bytes in `worktree.ps`)**:
- Canonical identity fields (never mutated or truncated): `paneKey`, `worktreeId`, `repo`, `branch`, `parentPaneKey?`.
- Bounded display fields: `workspaceName` (≤ 160 chars), `title` (≤ 200 chars), `forked`, `dotState`, `timeAt`, `preview` (separately derived, directive-safe, surrogate-safe ≤ 200 chars — §3.6.1), `agentType`, `unread?: boolean` (`undefined` when headless/unknown — §3.5.2), `clearable: boolean`, `workerCount: number`, `bot?`, `freshnessTtlMs?: number` (§3.5.3).
- **Explicit wire sort key**: every row carries `sortKey: { statusRank?: number; sortAt: number; paneKey: string }` and every group carries `groupSortKey: { hasNeedsYou: 0 | 1; latestAt: number; groupKey: string }` so cross-host k-way merges use the exact same ordering keys as the server (§3.3.3).

**Response shape**:
```ts
type AgentsListPageResult = {
  snapshotId: string
  runtimeEpoch: string
  revision: number
  /** Host wall-clock ms when this immutable snapshot was captured; used for bulk mutation cutoffs (§3.4.2) */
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
  /** True when the server stopped packing early to honor the 256 KiB UTF-8 envelope budget (§3.2.5) */
  truncatedByBytes?: true
  /** True when an oversized first row had optional display fields dropped to fit 256 KiB (§3.2.5) */
  reducedProjection?: true
}
```

#### 3.2.2 Traversal Consistency Model: Retained Immutable Snapshots in `RuntimeRpcStagedReplies`

**Why we drop the migration ring buffer and reuse `RuntimeRpcStagedReplies`**:
An incremental migration ring buffer adds complex per-chain vs. host-wide revision tracking, A→B→C section-migration edge cases, and still cannot guarantee progress once the ring overflows. Instead, we **reuse the existing held-reply store from PR #56671** (`src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts`) to retain bounded, immutable list snapshots:

1. **Shared store, shared limits (no second store)**:
   - Extend `RuntimeRpcStagedReplies` to hold typed `AgentsListSnapshot` records alongside raw staged reply strings, accounted against the **exact same limits and ownership rules**:
     - **Per-device ownership & access check**: every snapshot is bound to `deviceId` (and caller authorization scope `permission: 'workspace'` + `supportsWorktreeVisibilitySourceDefaults`); another device cannot read it.
     - **Per-device cap**: shares `MAX_CALLER_READ_REPLIES_PER_DEVICE = 4` (evicting the device's longest-unread entry when a 5th is created, checked *after* verifying the new entry fits the global budget so a failing allocation never evicts a live snapshot).
     - **Global & single-entry byte caps**: shares `RUNTIME_RPC_MAX_STAGED_REPLY_BYTES` (64 MiB single) and `MAX_STAGED_BYTES` (128 MiB global across all clients), using estimated in-memory byte accounting of the projected snapshot.
     - **Idle expiry**: shares `STAGED_REPLY_IDLE_MS = 60_000` (60 seconds), with `timer.refresh()` on every `agents.listPage` / `agents.listWorkers` read against that `snapshotId`.
     - **Socket-close cleanup**: shares `dropSocket(socket)` so a closed direct socket frees its held snapshots immediately.
2. **Immutable snapshot semantics**:
   - When the phone opens a view `(groupBy, normalized filters, query)` with no `cursor` and no `snapshotId`, the host builds **one** sorted, filtered immutable `AgentsListSnapshot` capturing `(snapshotId, runtimeEpoch, revision, capturedAt, filterHash, totals, groups, orderedRowsByGroup)` and stores it in `RuntimeRpcStagedReplies`.
   - Every subsequent page read — whether paginating `Done`, expanding `Idle`, expanding a collapsed workspace, or scrolling the group list — reads by **offset** from that **same immutable snapshot**, with an opaque cursor bound to `{ v: 1, snapshotId, runtimeEpoch, revision, filterHash, bodyKind: 'overview' | 'group' | 'flat', groupKey?, offset }`.
   - **Live changes never mutate a retained snapshot**: every group count, sort order, and row membership across all pages of a snapshot is 100% mutually coherent at `(runtimeEpoch, revision)`. There are zero moving-key holes, zero section-migration races, and zero duplicate rows across pages.
3. **Live-change notification (`agents.summary`)**:
   - `agents.summary` returns the host's live `(runtimeEpoch, revision, counts, activePreview)`.
   - When `summary.revision !== activeSnapshot.revision` (or `summary.runtimeEpoch !== activeSnapshot.runtimeEpoch`), the phone displays the non-intrusive floating pill **`List changed · Refresh`**.
   - Tapping the pill (or pulling to refresh) discards the old `snapshotId` and opens a fresh immutable snapshot at page 1.
4. **Expiry / eviction / unknown snapshot recovery**:
   - If a page read returns `snapshot_expired` (or `not_found`) because the snapshot aged past 60s idle, was evicted by the per-device/global cap, or was freed on socket close/reconnect, the phone **restarts at page 1 once automatically** (guarded by a single-restart token per user action so it never loops) and shows a brief inline/toast explanation (`"List refreshed from latest state"`). If the user is deep in a scroll, the UI scrolls smoothly back to the top of the refreshed view and explains why.
5. **Honest progress guarantee**:
   - Traversal is **complete and deterministic** (every matching row visited exactly once, zero gaps, zero duplicates) **while the user browses within the 60s idle retention window** (refreshed on each page read) and while the snapshot remains under the host's 128 MiB shared memory cap.
   - Pinned snapshots remain strictly subject to memory limits and idle expiry; if evicted or expired under memory pressure or long pauses, traversal cleanly restarts from page 1 on a fresh snapshot. (In-memory snapshot byte sizes remain estimates until measured at runtime.)

- **Regression scenario (Points 1 & 2 — moving keys, section migration & snapshot expiry)**:
  1. Host has 80 `Done` agents. Phone opens `Group by: Status` (`snapshotId: S1`, `revision: 10`), loading page 1 (rows 1–10) and page 2 (rows 11–35).
  2. While the user reads page 2, agent `X` (at rank 60 in `S1`) receives new output and moves to `Needs you` on the host (`revision: 11`), and workspace `W` (at group rank 35) becomes urgent.
  3. Because `S1` is immutable, tapping `"Show 25 more"` on `Done` reads rows 36–60 from `S1` by offset without skipping or duplicating any row; meanwhile `agents.summary` reports `revision: 11 !== 10` and surfaces the **`List changed · Refresh`** pill.
  4. User pauses for 70 seconds (`S1` expires after 60s idle) and then taps `"Show 25 more"`. Host returns `snapshot_expired`; phone automatically opens a fresh snapshot `S2` at page 1 once (showing `X` under `Needs you`) and displays `"List refreshed from latest state"`.

#### 3.2.3 `agents.summary` (Home Feed & Tab Badge)

- Returns `{ runtimeEpoch, revision, capturedAt, hostNow, counts: { needsYou, failed, working, done, idle, total }, activePreview: AgentListPageRow[] /* top 10 needsYou + working */ }`, strictly bounded to **≤ 64 KiB UTF-8**.
- Feeds `MobileHomeScreen.tsx:303` (`agentsBadge`), `MobileHomeFeedTab.tsx:141` (`Active` strip), and the Agents tab's `'List changed · Refresh'` revision check.
- Respects Home's `subscribed: homeFocused` gating (`use-mobile-home-data.ts:119, 133, 160`) so hidden Home performs zero background polling.

#### 3.2.4 Home Bots Data Ownership & Prerequisites for `omitAgents`

Home Bots (`mobile/src/home/bots/home-bot-rows.ts:193, 258-295`) reads:
1. `agentsByHome(worktreeInfo[pairedHostId])` (`:193`) — arbitrary agents in every bot's home worktree (any status).
2. `workersByHome(worktreeInfo[pairedHostId])` (`:259`) — arbitrary worker agents across non-bot worktrees mapped via `worktreeInfo[pairedHostId].rows` and `workspaceLineage`.
3. `byPane` (`:277-291`) — pane membership lookup (`paneKey -> agent`) for every member of every group room.
4. `unreadWorktreeIds` (`:281-291`) — unread status for hidden group-room home worktrees.

**Contract before any client may pass `omitAgents: true` on `worktree.ps` (PR 4)**:
1. **Bounded, paginated replacement RPC (`bots.homeAgentsSnapshot`)**:
   - Returns compact bot-scoped summaries (omitting raw `prompt`/`lastAssistantMessage`/`toolInput`, carrying only the status/preview/unread/pane-membership fields `home-bot-rows.ts` consumes): `{ snapshotId, runtimeEpoch, revision, homeAgents, botWorkers, groupRoomPanes, unreadBotWorktreeIds, nextCursor, hasMore }`.
   - **Bounded by bytes, not by assumption**: Even though scoped to bots, a host could have hundreds of bot workers or group rooms. `bots.homeAgentsSnapshot` enforces the same **256 KiB UTF-8 full-envelope cap** and offset continuation over a snapshot held in `RuntimeRpcStagedReplies`, with explicit `truncatedByBytes` / `hasMore` continuation so it never overflows a frame (including on delegated phones).
2. **Older-host gating**: A mobile client MUST ONLY pass `omitAgents: true` to `worktree.ps` when the host advertises capability for `agents.listPage`, `agents.summary`, **and** `bots.homeAgentsSnapshot` (keyed by `runtimeEpoch`).
3. **Cache omission semantics & `cachedHostWorktrees()` safety**:
   - `HomeWorktreeCounts` (`home-host-worktree-fetch.ts:33-48`) stores `agentsOmitted: true` (with `agents: undefined`), **never** `agents: []`, and uses a distinct query-key parameter `{ omitAgents }`.
   - `cachedHostWorktrees()` (`mobile/src/host-screen/catalog/host-list-queries.ts:119-133`) MUST check `!counts?.agentsOmitted` before borrowing `homeWorktreeCountsKey(hostId)?.catalog` to seed the wide-layout host list (when `agentsOmitted: true`, the wide-layout host list reads `hostWorktreeCatalogKey` directly so it never paints worktrees missing `agents[]`).
   - On desktop, `worktree.ps` keeps separate `WorktreeCatalogRowHashes` instances for full vs. `omitAgents: true` callers so omitted-agent polls never thrash full-catalog delta hashes.

- **Regression scenario (Point 3 — `omitAgents`, bounded `bots.homeAgentsSnapshot` & `cachedHostWorktrees`)**:
  1. Host has 2 bots (one with 350 workers across other workspaces and a 4-member group room) plus 940 non-bot agents.
  2. *Capable desktop*: Mobile fetches `bots.homeAgentsSnapshot` across 2 ≤ 256 KiB UTF-8 frames via `nextCursor`, and calls `worktree.ps({ omitAgents: true })`. Home Bots renders all bot statuses, worker counts, and group-room pane activity; `HomeWorktreeCounts` records `agentsOmitted: true`; `cachedHostWorktrees()` declines the omitted seed so the wide-layout host list reads `hostWorktreeCatalogKey` instead.
  3. *Older desktop*: Mobile calls `worktree.ps` without `omitAgents`; Home Bots and `cachedHostWorktrees()` behave identically to today.

#### 3.2.5 Complete UTF-8 Byte Budgets, Delegated Phones, and Server Data Source

**Full-envelope UTF-8 byte accounting**:
Row counts alone do not bound serialized size. Every new RPC accounts for the **entire serialized RPC response envelope in UTF-8 bytes** (`Buffer.byteLength(JSON.stringify(response), 'utf8')`), including RPC envelope metadata, `snapshotId`, `runtimeEpoch`, `revision`, `totals`, `nextCursor`, group headers, and every field of every row:

| Limit | `agents.listPage` | `agents.summary` | `agents.listWorkers` | `agents.getRows` | `bots.homeAgentsSnapshot` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Input `limit` max** | 50 rows / 30 groups | fixed (top 10) | 50 workers | 50 `paneKeys` | 100 entries |
| **Input `previewLimit` max** | 25 rows/group (≤ 60 total) | N/A | N/A | N/A | N/A |
| **Input string caps** | `query ≤ 256`, `groupKey ≤ 256`, `cursor ≤ 1024` | N/A | `parentPaneKey ≤ 256`, `cursor ≤ 1024` | each key ≤ 256 | `cursor ≤ 1024` |
| **Hard UTF-8 envelope cap** | **256 KiB** | **64 KiB** | **128 KiB** | **64 KiB** | **256 KiB** |

- **Explicit over-budget behavior (including an oversized first row or first group)**:
  - Canonical identity fields (`paneKey`, `worktreeId`, `repo`, `branch`, `parentPaneKey`) are **never truncated or rewritten**.
  - Desktop tracks running UTF-8 byte size of the full envelope as it packs groups/items. Before exceeding 256 KiB (after at least 1 group/item), it stops packing, sets `hasMore: true`, `truncatedByBytes: true`, and emits `nextCursor` for the next offset.
  - **Oversized first group (overview mode)**: If group #1 with `previewLimit` rows would exceed 256 KiB, desktop progressively reduces group #1's preview count down to 1 row, or 0 rows (header-only with `hasMore: true`) so group #1 fits within 256 KiB.
  - **Oversized first row**: If a single row's full DTO would exceed 256 KiB (e.g., pathological multi-KB path/branch in canonical fields), desktop emits a **reduced projection** (`reducedProjection: true`, dropping optional display fields `preview: ''`, `bot` avatar, `title` trimmed to 64 chars while keeping canonical identities intact). If even that minimal canonical-identity row + envelope exceeds 256 KiB, desktop returns a **defined bounded error** (`row_exceeds_page_budget`, never an unbounded frame).
- **Delegated phones (exact snapshot placement & relay path)**:
  - **Where the snapshot lives**: The immutable `AgentsListSnapshot` lives on the **execution host** (the paired server whose agents are listed — e.g. a Linux server), stored in that execution host's `RuntimeRpcStagedReplies` table keyed by `deviceId`.
  - **How it is read through a relaying desktop**: Unlike `rpc.readStagedReply` (which a relaying desktop intercepts locally, forcing `effectiveStagedReplyCapabilities` in `src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts:74-82` to strip `rpc.staged-reply.v1`), `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, and `bots.homeAgentsSnapshot` are standard `EXECUTION_HOST_METHODS` forwarded end-to-end by the relaying desktop to the execution host. Because every reply is strictly bounded to **≤ 256 KiB UTF-8** (well under the 4 MiB frame limit), every initial snapshot open and every offset page read travels in a single ordinary frame through the relay with **zero staged-reply fallback**.
  - **Relay socket lifecycle**: Because the relay-to-execution-host socket can outlive a dropped phone connection, the execution host's 60s idle expiry and per-device cap of 4 bound retained memory even if the phone disconnects unexpectedly.
- **Page & summary data source + scan coalescing (no unrelated index rewrite)**:
  - Creating a new snapshot (or answering `agents.summary`) runs **one coalesced projection build** from the host's runtime agent sources + `AgentListPublication` verdicts (`src/main/runtime/workspaces/process-listing/runtime-worktree-agent-rows.ts:80-150`), sharing a single-flight in-flight promise across concurrent callers.
  - Reading pages 2..N (or expanding groups/workers) from a retained snapshot does **zero** process-list scans — it slices the immutable array in memory.
  - Repeated full process-list scans remain a conditional cost to measure when creating snapshots under heavy churn; no unrelated mandatory index rewrite is required for this design.

- **Regression scenario (Points 3 & 6 — full-envelope UTF-8 budget, oversized first row & delegated phone)**:
  1. A delegated phone (relayed through a desktop, with `rpc.staged-reply.v1` stripped) opens `agents.listPage({ groupBy: 'workspace', limit: 30, previewLimit: 25 })` on a paired execution host whose rows have long UTF-8 CJK titles and paths.
  2. Snapshot is stored on the execution host in `RuntimeRpcStagedReplies`. Envelope + 11 groups reaches 249 KiB UTF-8; group 12 would exceed 256 KiB, so host stops packing and returns 11 groups + `hasMore: true, truncatedByBytes: true, nextCursor`.
  3. On a synthetic workspace where row #1's canonical `branch` + `worktreeId` + `preview` would exceed 256 KiB, host first drops optional display fields (`reducedProjection: true`) while preserving exact canonical IDs; if canonical IDs alone exceed 256 KiB, host returns `row_exceeds_page_budget` rather than an oversized frame.

---

### 3.3 Grouping, UI Pagination, and Cross-Host Merging

#### 3.3.1 What "paginate all data" means in the UI

**Virtualized `Animated.SectionList` + Collapsible Grouped Sections + Bounded Initial Slices + Inline `"Show more"` / Infinite Scroll**:

1. **Default view (`Group by: Status`)**:
   - `Needs you` (expanded, up to 25), `Failed` (expanded, up to 15), `Working` (expanded, up to 25), `Done` (expanded, first 10 + inline `Show 25 more · N remaining`), `Idle` (**collapsed by default**, 0 idle rows fetched until tapped; tapping reads page 1 from the active snapshot at 25/page).
2. **Data-grouped views (`Workspace`, `Project`, `Agent`, `Computer`)**:
   - Groups paginate 20 at a time (`onEndReached`).
   - Collapsible headers show flush-left title + count + optional orange `needsYou` badge + trailing right chevron (never a leading left chevron).
   - Groups with `needsYou > 0` (or top 3 most-recent) start expanded with 5 preview rows + inline `Show 25 more · N remaining`; quiet groups start collapsed (0 rows fetched until expanded).
   - **940-agent workspace**: Shows 5 preview rows + `Show 25 more (935 remaining)` + `Search inside <workspace>` action on the same left rail.
3. **Eliminate the 30s full-list re-render**: Move relative time formatting into a `<RelativeTime at={row.timeAt} />` leaf subscribed to `useNow(30_000)` so `SectionList` row props stay referentially stable.

#### 3.3.2 Search & Filter

- Debounced (250 ms) server-side `query` opens a fresh immutable snapshot on each selected/connected host and renders a flat virtualized list (25–30 rows/page, infinite scroll) with total match count from `totals.total`; clearing search restores the cached grouped view.
- Filters (`groupBy`, `unreadOnly`, `showWorkers`, `hostFilter`) are normalized into a canonical `filterHash` bound to both TanStack Query keys and opaque server cursors (§3.3.3).

#### 3.3.3 Cross-Host Merging, Refill Frontier & Lifecycle Edges

When `hostFilter === null` (`All computers`) across multiple paired hosts:
1. **Wire comparison keys & tie-breaks**:
   - Row total order: `(statusRank ASC, sortAt DESC, hostId ASC, paneKey ASC)`.
   - Group total order: `(hasNeedsYou DESC, latestAt DESC, hostId ASC, groupKey ASC)`.
   - Deterministic tie-breaking on `(hostId, paneKey)` / `(hostId, groupKey)` eliminates ordering ambiguity across hosts.
2. **Grouping modes across hosts**:
   - `desktop`: Each host is its own section with an independent snapshot and cursor.
   - `workspace` & `project`: Group keys are host-qualified (`${hostId}:${id}`, `agent-list-model.ts:221, 227`); each group belongs to one host and paginates directly from that host's snapshot.
   - `status`: Client k-way merges rows per status bucket across all connected hosts' immutable snapshots using the row total order above.
   - **`agent` type** (`agent-list-model.ts:231-234`): Global across hosts, keyed by normalized `agentTypeKey` (`formatAgentTypeLabel(agentType)`). Each host returns `{ agentTypeKey, title, totalCount, needsYouCount, unreadCount, latestAt, hasMore }`; client merges matching `agentTypeKey` groups (summing counts, taking `max(latestAt)`) and paginates rows inside the merged group with the strict refill frontier below.
3. **Per-host cursors & strict refill frontier invariant**:
   - Per merged section/group, client maintains per-host state: `{ snapshotId, buffer: AgentListPageRow[], cursor: string | null, hasMore: boolean, status: 'ready' | 'loading' | 'error' | 'offline' }`.
   - **Refill frontier rule**: While emitting the next merged page, if *any* connected host has `buffer.length === 0 && hasMore === true && status === 'ready'`, the merger **MUST NOT emit a row from another host that could sort after that exhausted host's next row**. It fetches that host's next snapshot page first before advancing the merged frontier.
   - Only hosts with `hasMore === false`, `status === 'offline'`, or `status === 'error'` are excluded from the frontier.
4. **Provisional counts & recovered-host reinsertion**:
   - **Provisional counts**: While any host in `All computers` is `offline` or `error`, affected section/global-group counts display as provisional (e.g., `14+` alongside an inline `"1 computer offline"` or `"<host> couldn't load · Retry"` note) so partial counts are never mistaken for fleet totals.
   - **Recovered host**: When an offline/errored host reconnects (or succeeds on `Retry`):
     - If the user is near the top of the list (scroll offset < 120 pt), client opens the recovered host's snapshot and recomputes the merged frontier cleanly from offset 0 across all connected hosts.
     - If the user is scrolled down (scroll offset ≥ 120 pt), client keeps the current scroll position stable and surfaces **`<host> connected · Refresh`** so tapping it performs a clean sorted reinsertion without jumping mid-read.
5. **Cursor binding, generations & stale-response handling**:
   - **Filter & epoch binding**: Server cursors encode `{ snapshotId, runtimeEpoch, revision, filterHash, bodyKind, groupKey, offset }`. Mismatching `filterHash` or `runtimeEpoch` returns `invalid_cursor` / `snapshot_expired`.
   - **Generation guard**: Client increments a monotonic `generation` counter whenever `filterHash`, `hostFilter`, or a host's connection generation changes, discarding any late response from an older generation.

- **Regression scenario (Points 4a & 5 — refill frontier, `agent` grouping, provisional counts & recovered host)**:
  1. Host A returns 25 `Done` rows (`sortAt: 1000..760`, `hasMore: true`, next row `750`). Host B returns 25 `Done` rows (`sortAt: 700..460`, `hasMore: false`). Host C is `offline`.
  2. Header shows provisional count (`50+`) with `"1 computer offline"`. After emitting Host A's 25 rows, the refill frontier pauses before emitting Host B's `700`, fetches Host A's page 2 (`750..510`), and emits `750..710` ahead of Host B's `700`.
  3. While scrolled to page 3, Host C reconnects; client surfaces `"Host C connected · Refresh"` instead of mutating rows above the viewport. Tapping it opens fresh snapshots across A, B, and C and merges in exact sorted order.
  4. User types `"mig"` (gen 1, slow) then `"migration"` (gen 2, fast); gen 2 renders and late gen 1 is discarded.

---

### 3.4 Refresh, Live Updates & Bulk Mutation Contracts

#### 3.4.1 Live Updates Without Mutating Active Snapshots

- Desktop emits `agentListChanged` / `worktreeRowsChanged` (3s floor), invalidating `agents.summary` (while Home is focused).
- When `agents.summary` reports `revision !== activeSnapshot.revision` (or `runtimeEpoch` changed):
  - **Near top (scroll offset < 120 pt) and only page 1 loaded**: Client may silently open a fresh page-1 snapshot so the top of the list stays live.
  - **Scrolled down or multiple pages loaded**: Active snapshot stays untouched; client shows the **`List changed · Refresh`** pill so scroll position and offset traversal never jump.
- **Pull-to-refresh**: Opens fresh snapshots at page 1 for all connected hosts and redials offline hosts (`use-mobile-home-data.ts:231-240`).

#### 3.4.2 Bulk Mutations (`Mark all read`, `Clear finished`) & Non-Narrowing Fallback

- **Desktop scoped bulk RPCs bound to observed host state (NOT handler arrival time, NOT phone clock)**:
  - `agentActivity.markAllRead({ filter, section?, snapshotId?, observedAt })`
  - `agentActivity.clearFinished({ filter, section: 'done' | 'all', snapshotId?, observedAt })`
  - **Observed host cutoff**: Client passes `snapshotId` and `observedAt = activeSnapshot.capturedAt` (the **host's own clock** recorded when the user's snapshot was captured — never `Date.now()` on the phone, and never handler arrival time on the desktop!).
  - On the host, if `snapshotId` is still retained, desktop uses that snapshot's exact `capturedAt` (and/or member `paneKeys` + per-row `sortAt` at snapshot time); if `snapshotId` expired, desktop clamps `observedAt` to `<= hostNow` and only marks/clears panes whose last turn/change timestamp is `<= observedAt` and whose desktop verdict has `clearable === true` (so `Done` clear never clears `Failed` or active agents, and any turn finishing *in transit* after `capturedAt` is preserved!).
  - Both RPCs preserve `applyOrMarkWithoutWindow()` (`src/main/runtime/rpc/methods/workspaces/agent-activity-methods.ts:45-68`) for headless hosts.
- **Older-desktop fallback (no silent scope narrowing)**:
  - When falling back to `worktree.ps` on an older desktop, the phone holds the **full matching legacy catalog** in `worktreeInfo[hostId].agents`.
  - `Mark all read` and `Clear finished` MUST collect `paneKeys` over the **full matching legacy catalog** (filtered by active `query`/`unreadOnly`/`section`, matching `MobileHomeAgentsTab.tsx:85-93`), passing `upToTimestamp` from the host's observed row stamps where supported, and chunking via `sendAgentActivity()` (`PANE_KEYS_PER_REQUEST = 500`, `use-agent-activity-writes.ts:10, 41`) — **never** narrowing the action to the 10–25 visible rows.

- **Regression scenario (Point 4b — observed-state bulk cutoff & fallback scope)**:
  1. User views snapshot `S1` (`capturedAt: 1000` on host clock) and taps `Clear` on `Done`. While the RPC is in transit, agent `Z` finishes on the host at `1002`. Desktop applies `clearFinished` with cutoff `1000` (from `S1.capturedAt`): `Z` (`1002 > 1000`) is **not** cleared, `Failed` agents are untouched, and only clearable `Done` agents `<= 1000` are cleared.
  2. On an older desktop without `agents.listPage` (80 `Done` agents in `worktree.ps`, 10 visible via client slicing), tapping `Clear` on `Done` collects all 80 clearable `Done` `paneKeys` from the full legacy catalog.

---

### 3.5 Integration Contracts (Workers, Headless Verdicts, Legacy Freshness, Scroll Adapter, Auth & Optimistic Writes)

#### 3.5.1 Worker Visibility & Pagination

Preserve all three worker display modes (`mobile/src/agents/agent-list-model.ts:112-137`):
- **`showWorkers: false`**: Desktop hides folded children (`verdict.foldedChild === true`, or `depth > 0 && !needsYou` without a verdict) and surfaces live/unfolded workers at top level.
- **`showWorkers: true` under `groupBy: 'status'`**: Flat mode — every worker appears under its own status bucket as a top-level row.
- **`showWorkers: true` under non-status groupings**: Coordinators carry `workerCount` without embedding `workers[]`; any worker with `needsYou` is surfaced at top level (`agent-list-model.ts:134-136`). Tapping `N workers` calls `agents.listWorkers({ snapshotId, parentPaneKey, cursor, limit: 25 })` (reading from the same immutable snapshot when retained, bounded to ≤ 128 KiB UTF-8/page).

#### 3.5.2 Headless Unknown-Verdict Semantics

When no desktop window has published `AgentListPublication` (`runtime-worktree-agent-rows.ts:90-91`, `agent-list-rows.ts:110-130`):
- `AgentListPageRow.unread` MUST be `undefined` (omitted), **never** `false` — no bell, no read/unread swipe actions, and `unreadOnly: true` keeps unknown-verdict rows (`agent-list-model.ts:104-110`).
- `AgentListPageRow.clearable` is `false`.
- Existing windowless fallback in `agent-activity-methods.ts:38-86` (`WINDOWLESS_ERRORS`, `applyOrMarkWithoutWindow`, `windowlessReadPatch`) is preserved unchanged.

#### 3.5.3 Legacy Freshness & Host/Phone Clock Conversion

- When a window verdict is absent, `agents.listPage` computes `dotState` on the **host** using the host's own clock.
- To avoid host-vs-phone clock skew, desktop emits a relative duration `freshnessTtlMs?: number` (ms until a live non-verdict row would cross its stale threshold) rather than a raw host epoch timestamp. The client converts it to a local monotonic deadline (`Date.now() + freshnessTtlMs`) on arrival; when the earliest visible row's timer expires without a push event, client refreshes `agents.summary`.
- Connection-level staleness (`stale: true`, dimmed row) remains controlled by `!connected || !live` on the phone.

#### 3.5.4 `SectionList` Scroll Adapter

`useMobileHomeTabTitle` (`mobile/src/home/tabs/MobileHomeTabHeader.tsx:33-57`) currently types `scrollRef` as `ScrollViewInstance` and calls `scrollRef.current?.scrollTo({ y: offset, animated: true })` (`:38`).
- Extend `useMobileHomeTabTitle` to accept `ScrollViewInstance | SectionList<unknown, unknown>` and resolve `scrollTo` via `getScrollResponder()`:
  ```ts
  const responder = 'getScrollResponder' in node ? node.getScrollResponder() : node
  responder?.scrollTo?.({ y: offset, animated: true })
  ```
- Preserves collapsing `PageTitle` (`MobileHomeTabHeader.tsx:41-64`) and pull-to-refresh fold settling (`MobileHomeAgentsTab.tsx:196`) on `Animated.SectionList`.

#### 3.5.5 Authorization Boundaries

- All new RPCs (`agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`, `agentActivity.markAllRead`, `agentActivity.clearFinished`, `bots.homeAgentsSnapshot`) declare `permission: 'workspace'` and are allowlisted in `EXECUTION_HOST_METHODS` (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts:15`).
- All projections enforce `supportsWorktreeVisibilitySourceDefaults(context)` (`worktree-catalog-methods.ts:35-38`).
- Snapshots in `RuntimeRpcStagedReplies` enforce `deviceId` ownership, `runtimeEpoch` match, and Zod-validated cursors (`filterHash` match).

#### 3.5.6 Optimistic Write Recovery & Targeted Authoritative Reread

Preserve `useAgentActivityWrites` (`mobile/src/agents/use-agent-activity-writes.ts:68-144`) token-scoped `pendingActivity` overlay and rollback semantics, with **targeted authoritative reconciliation** for rows on any page (not just page 1):
- **Single-row `setRead` / `clear`**:
  1. Apply optimistic overlay under `(hostId, token)` (`tokenRef.current += 1`).
  2. On success, failure, or timeout/partial write: call **`agents.getRows({ paneKeys })`** (≤ 64 KiB UTF-8) to fetch the host's authoritative current state for the exact mutated `paneKeys` (even if the row is on page 4!), patch those rows in-place in the client's view cache, and refresh `agents.summary` counts.
  3. Only after observers receive the authoritative patch (`notifyManager.schedule`), clear `pending` entries matching `entry.token === token` — preserving any overlapping newer write (`token2 > token1`) on the same `paneKey`!
  4. On refusal, return `AgentActivityFailure` (preserving `needsDesktopWindow` handling, `:122-127`).
- **Scoped bulk `markAllRead` / `clearFinished`**: Apply bulk optimistic overlay; on settle (success or failure), invalidate the active snapshot and open a fresh page-1 snapshot + `agents.summary` before clearing the bulk token.

- **Regression scenario (Points 4c & 6 — targeted page-4 reread, overlapping tokens, headless verdicts & scroll adapter)**:
  1. User swipes `Mark read` on row `R` on page 4 (token 1, times out on the wire) and immediately swipes `Mark unread` on `R` (token 2). Token 1's catch block calls `agents.getRows([R])`, patches `R`, and clears only token 1 — token 2's optimistic bell remains intact until token 2's own `agents.getRows([R])` settles.
  2. On a headless host, `agents.listPage` returns `unread: undefined, clearable: false`; `unreadOnly: true` preserves those rows; a refused `unread` write rolls back cleanly.
  3. Scrolling `Animated.SectionList` past the 24pt `Agents` title collapses into `MobileHomeTabHeader` and snaps via `getScrollResponder()?.scrollTo(...)`.

---

### 3.6 Compatibility & Preview Safety

#### 3.6.1 Released-Phone Compatibility & Directive-Safe Preview Derivation

**No blanket raw-field truncation on legacy `worktree.ps`**:
- Upstream field bounds already exist in `src/shared/agent-status/contracts/agent-status-field-normalization.ts:8-10, 40` and `src/shared/agent-status/contracts/agent-status-types.ts:225, 325-332`:
  - `prompt`: already bounded at **200 chars** (`AGENT_STATUS_MAX_FIELD_LENGTH`).
  - `toolInput`: already bounded at **160 chars** (`AGENT_STATUS_TOOL_INPUT_MAX_LENGTH`).
  - `lastAssistantMessage`: bounded at **8,000 chars** (`AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH`) and explicitly **not** truncated like `toolInput` (`agent-status-types.ts:163`).
- Raw-truncating `lastAssistantMessage` in `worktree.ps` would break released phones via mid-directive slicing (`withoutNativeChatVisualDirectiveLines()` in `mobile/src/agents/agent-list-row-text.ts:31-34`, `src/shared/native-chat/visuals/native-chat-visual-directive.ts:1-13, 112-148`) and broken suffix-only search (`agentListEntryMatches()`, `agent-list-row-text.ts:58-70`).
- **Solution**:
  - **Released phones**: Keep all legacy `worktree.ps` raw fields intact.
  - **New apps (`agents.listPage`)**: Desktop derives a dedicated `preview` field by running `withoutNativeChatVisualDirectiveLines()` and `formatAgentToolPreviewLine()` **before** surrogate-safe truncation (`truncatePreservingSurrogates`, ≤ 200 chars).
  - **Suffix search preserved**: Server-side `agents.listPage({ query })` matches against the **full untruncated** `lastAssistantMessage` (plus `title`, `workspaceName`, `branch`, `repo`, `agentType`, `prompt`).

- **Regression scenario (Point 2 — real visual-directive grammar & suffix search)**:
  1. An agent's `lastAssistantMessage` is 600 chars: 210 chars of prose, a newline, a whole-line visual directive using the exact parser grammar (`native-chat-visual-directive.ts:1, 7`):
     ```
     ::orca-visual{file="perf.html" title="Latency"}
     ```
     spanning chars 212–258, a newline, and a concluding paragraph ending with `"ticket-9981"` at chars 580–600.
  2. On a **released phone** (`worktree.ps`): `lastAssistantMessage` arrives intact; `withoutNativeChatVisualDirectiveLines` strips the `::orca-visual{...}` line cleanly and searching `"ticket-9981"` matches.
  3. On a **new phone** (`agents.listPage`): `preview` arrives already stripped of `::orca-visual{...}` and surrogate-safe truncated to ≤ 200 chars (zero leaked directive syntax), and `agents.listPage({ query: 'ticket-9981' })` matches server-side against the full message.

#### 3.6.2 New App + Older Desktop Fallback & Capability Lifecycle

- **Method-unavailable vs. authorization denial**: Fallback to `worktree.ps` happens **only** when the desktop replies `isMobileMethodUnavailableError` (`method_not_found` naming `agents.listPage`). Real authorization denials (`permission_denied`, `unauthorized`, `forbidden`) MUST surface an explicit error state and NEVER trigger silent fallback.
- **Incarnation reset**: Capability flags (`desktopSupportsAgentPaging`, `desktopSupportsBotsSnapshot`) are keyed by `(hostId, runtimeEpoch)` and reset whenever a host reconnects with a new `runtimeEpoch` (e.g., after a desktop upgrade).
- When falling back on an older desktop, the client uses PR 1's virtualized `Animated.SectionList` + collapsible groups + client slicing while keeping bulk actions scoped to the full matching legacy catalog (§3.4.2).

---

### 3.7 Alternatives Considered & Recommendation

| Option | Mechanism | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **Alt A: Client-only virtualization + slicing (PR 1 alone)** | Keep `worktree.ps` as-is; swap `ScrollView` → `SectionList` + collapsible groups + client `"Show more"`. | Zero protocol risk; fixes render/memory jank immediately (~500 LOC); works on all desktop versions. | Does **not** fix ~10–11 MB initial download, ~1.3 MB/3s delta amplification on the 940-agent workspace, high parse heap, or >4 MiB failures on delegated paired hosts. |
| **Alt B: Stateless keyset + migration ring buffer** | Stateless keyset cursors + bounded server migration ring buffer to patch rows that crossed the cursor. | Zero per-phone snapshot retention. | Complex host-wide vs. per-chain revision semantics, A→B→C section-migration edge cases, and still expires under heavy churn without guaranteeing progress. |
| **Recommended: PR 1 client virtualization first, then retained immutable snapshot paging in `RuntimeRpcStagedReplies` (PR 2–4)** | Ship PR 1 independently; then reuse `RuntimeRpcStagedReplies` (PR #56671) for bounded immutable `AgentsListSnapshot` offset paging + ≤ 256 KiB UTF-8 envelope cap + `'List changed · Refresh'` via `agents.summary`. | Shares PR #56671's proven store, ownership, caps, and expiry; zero moving-key holes or migration complexity while within 60s retention; works in single ≤ 256 KiB frames over relays for delegated phones; honest progress guarantee; PR 1 delivers immediate render relief with zero protocol risk. | Snapshots expire after 60s idle or under 128 MiB pressure (restarting cleanly at page 1 once); requires `bots.homeAgentsSnapshot` before `omitAgents: true` can shrink `worktree.ps`. |

**What evidence would disprove this recommendation?**
1. **Desktop snapshot build latency**: If profiling on a 4,000-workspace Mac shows one coalesced projection build takes >400 ms, snapshot creation itself becomes noticeable on filter/search toggles and would justify an incremental in-memory agent index later.
2. **Retention pressure**: If real-world usage frequently hits the 4-snapshot-per-device cap or 60s idle expiry mid-browse (causing frequent `"List refreshed"` restarts), the idle TTL or per-device slot count would need tuning.
3. **Cross-host clock skew**: If multi-host k-way merge under `All computers` + `Status` produces confusing interleaving across hosts with skewed clocks, `All computers` should default to `groupBy: 'desktop'`.

---

## 4. Failure Modes & Mitigations Summary

| Failure mode | Mitigation |
| :--- | :--- |
| **1. Moving keys & section migration** | Immutable snapshot retained in `RuntimeRpcStagedReplies` guarantees complete, gap-free, duplicate-free offset traversal within the 60s idle window; `agents.summary` surfaces `'List changed · Refresh'` when live `revision` advances (§3.2.2). |
| **2. Snapshot expiry / eviction / reconnect mid-scroll** | `snapshot_expired` / `not_found` triggers one automatic clean restart at page 1 with a brief `"List refreshed from latest state"` explanation; loaded rows stay visible (`stale`) while offline (§3.2.2). |
| **3. Paired host offline / recovered host** | Per-host independent snapshots; offline/errored host shows provisional counts (`14+`) + inline `Offline` / `Retry`; reconnecting mid-scroll surfaces `"<host> connected · Refresh"` instead of jumping scroll (§3.3.3). |
| **4. Very large single workspace (940 agents) & oversized rows** | 5-row workspace preview + `Show 25 more` + `Search inside <workspace>`; `Idle` collapsed (0 fetched); strict 256 KiB UTF-8 full-envelope cap with progressive preview trimming, `reducedProjection: true`, or `row_exceeds_page_budget` — works in single frames on delegated phones (§3.2.5). |
| **5. Partial / overlapping writes on deep pages** | Bulk cutoff bound to host `snapshot.capturedAt` (never phone clock or handler arrival); single-row mutations reconcile via targeted `agents.getRows({ paneKeys })` while preserving overlapping-write tokens (§3.4.2, §3.5.6). |

---

## 5. HTML Mockup

Interactive static HTML mockup (invented data only, dark-mode Orca mobile palette from `mobile/src/theme/mobile-theme.ts:8-119`, zero external network loads):

- **Path**: `docs/mobile-agents-pagination-mockup.html`
- **UX rules enforced**:
  - **No leading left chevrons** before row or section labels; titles stay flush-left, chevrons trail on the right.
  - **No zig-zag right-heavy second rows**: stacked lines share the same left rail at full width; pagination footers use a balanced single row with primary action on the left rail and quiet remaining count trailing right.
- **No UX changes required for D2 revision**: All D2 revisions are server-retention, byte-budget, mutation-reconciliation, and lifecycle-contract changes; the visual layout and interactive flows in the mockup remain unchanged.

---

## 6. Restructured PR Split & Updated Size Estimate

Total estimated scope: **~1,780–2,300 changed lines across ~26–34 files**, split into **4 PRs** with **client virtualization first and completely independent** (zero protocol risk):

| PR | Ships with | Est. LOC | Est. files | Scope |
| :--- | :--- | :---: | :---: | :--- |
| **PR 1: Mobile virtualized `SectionList` + scroll adapter + collapsible groups** | App release (independent) | ~450–550 | 6–8 | Replace `ScrollView` with `Animated.SectionList` in `MobileHomeAgentsTab.tsx`; extend `useMobileHomeTabTitle` with `SectionList` `getScrollResponder()` scroll adapter; collapsible group headers; per-section `"Show more"` client slicing; `<RelativeTime>` leaf; preserve full-catalog bulk action scope on existing `worktree.ps` data. Fixes render cost immediately with zero protocol risk. |
| **PR 2: Desktop immutable snapshot paging RPCs (reusing `RuntimeRpcStagedReplies`)** | Desktop | ~450–600 | 7–9 | Extend `RuntimeRpcStagedReplies` to hold bounded immutable `AgentsListSnapshot` entries (sharing per-device cap of 4, 64/128 MiB cap, 60s idle expiry, socket-close cleanup, `deviceId` ownership); add `agents.listPage` (offset paging, 256 KiB UTF-8 full-envelope budget with reduced-projection / `row_exceeds_page_budget`, directive-safe `preview`, single-flight coalescing), `agents.summary`, `agents.listWorkers`, `agents.getRows`, scoped `agentActivity.markAllRead` / `clearFinished` bound to `snapshot.capturedAt` (preserving `applyOrMarkWithoutWindow`), `EXECUTION_HOST_METHODS` allowlist, contract tests. Leaves legacy `worktree.ps` untouched. |
| **PR 3: Mobile snapshot-paging integration, k-way merge & fallback** | App release | ~500–650 | 7–9 | Wire `agents.listPage`, `agents.summary`, `agents.listWorkers`, `agents.getRows`; cross-host k-way merge with strict refill frontier, provisional counts, & global `agent`-type grouping; `'List changed · Refresh'` pill + single automatic page-1 restart on `snapshot_expired`; generation-guarded stale-response suppression; targeted `agents.getRows` reconciliation preserving overlapping-write tokens; `runtimeEpoch`-keyed capability detection (distinguishing `method_not_found` from auth denial) with fallback to PR 1. |
| **PR 4: Bounded `bots.homeAgentsSnapshot` + `worktree.ps({ omitAgents: true })`** | Desktop + App follow-up | ~380–500 | 6–8 | Ship bounded/paginated `bots.homeAgentsSnapshot` (≤ 256 KiB UTF-8/frame, reusing `RuntimeRpcStagedReplies`) on desktop; migrate Home Bots to consume it; enable `worktree.ps({ omitAgents: true })` with separate `WorktreeCatalogRowHashes` slot on desktop and `agentsOmitted: true` cache discriminator (keeping `cachedHostWorktrees()` safe) only when host advertises all required capabilities. |
| **Total** | 1 Independent App + 1 Desktop + 1 App + 1 Follow-up | **~1,780–2,300** | **~26–34** | Every PR stays ~380–650 lines and is independently shippable and revertible. |
