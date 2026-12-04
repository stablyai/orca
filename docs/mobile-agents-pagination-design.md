# Design: Mobile Agents Tab — Server-Side Pagination & Virtualized Grouped Lists

**Status:** Proposal (source-only design, revised for D1 review)  
**Author:** Design task (`task_66fb0747549d` / revision `task_d08164f00857`)  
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
4. **Shared consumers of `worktreeInfo[hostId].agents`**:
   - `MobileHomeScreen.tsx:303` (`agentsBadge={data.agentsNeedingYou.length}` from `selectAgentsNeedingYou`, `use-mobile-home-data.ts:253`).
   - `MobileHomeFeedTab.tsx:105, 141` (`Active` agents strip via `useHomeActiveAgents`, `mobile/src/home/use-home-active-agents.ts:18-53`).
   - `MobileHomeDesktopRow.tsx:70` (`totalWorktrees` and `activeCount` per desktop card).
   - `useHomeBots` (`mobile/src/home/bots/use-home-bots.ts:148`, `mobile/src/home/bots/home-bot-rows.ts:193, 258-295`), which reads arbitrary bot-home agents, cross-workspace bot workers, group-room pane membership (`byPane`), and `unreadWorktreeIds`.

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
| **Desktop RPCs** | **Desktop release** | 1. Add `agents.listPage`, `agents.summary`, `agents.listWorkers`, and scoped bulk `agentActivity.markAllRead` / `agentActivity.clearFinished`, allowlisted in `EXECUTION_HOST_METHODS`.<br>2. Add `bots.homeAgentsSnapshot` (prerequisite for `worktree.ps({ omitAgents: true })`, §3.2.4).<br>3. Leave legacy `worktree.ps` raw fields completely intact for released phones (§3.6.1). |
| **Mobile App Release** | **App Store / Play Store release** | 1. Replace `ScrollView` in `MobileHomeAgentsTab.tsx` with virtualized `Animated.SectionList` + `useMobileHomeTabTitle` scroll adapter (§3.5.4).<br>2. Adopt `agents.listPage`, `agents.listWorkers`, and `agents.summary` (with automatic fallback to `worktree.ps` client-side slicing on older desktops, preserving full-catalog bulk scope).<br>3. Collapsible grouped sections with server counts, per-section `"Show more"` + infinite scroll, debounced server search, revision-aware live refresh, and (once `bots.homeAgentsSnapshot` is supported) `worktree.ps({ omitAgents: true })`. |

### 3.2 Server-Side Paging API (`agents.listPage`, `agents.summary`, `agents.listWorkers`)

#### 3.2.1 `agents.listPage` request & response contract

```ts
type AgentsListPageParams = {
  groupBy: 'status' | 'workspace' | 'project' | 'agent' | 'desktop'
  /** Omitted for top-level grouped overview; set (e.g. 'status:done', 'workspace:<id>', 'agent:claude') to page inside one group. */
  groupKey?: string
  /** Server-side filters (normalized before hashing into filterHash) */
  query?: string             // max 256 chars
  unreadOnly?: boolean
  showWorkers?: boolean
  /** Opaque base64url keyset cursor from previous page; max 1024 chars */
  cursor?: string
  /** Rows per page (default 25, max 50) or groups per page in overview mode (default 20, max 30) */
  limit?: number
  /** Per-group inline preview cap in overview mode (default 5 for workspace/project/agent, 10-25 for status; max 25) */
  previewLimit?: number
  /** Client's last known revision for this host/filter, used to return bounded moving-key migrations (§3.2.2) */
  sinceRevision?: number
}
```

**Compact row DTO (`AgentListPageRow`, estimated ~350–450 bytes vs. ~1,400 bytes in `worktree.ps`)**:
- `paneKey` (≤ 256 chars), `worktreeId`, `workspaceName` (≤ 160 chars), `repo`, `branch`, `title` (≤ 200 chars), `forked`, `dotState`, `timeAt`, `preview` (separately derived, directive-safe, surrogate-safe ≤ 200 chars — see §3.6.1), `agentType`, `unread?: boolean` (`undefined` when headless/unknown — see §3.5.2), `clearable: boolean`, `workerCount: number`, `bot?`, `parentPaneKey?`, `freshnessExpiresAt?: number` (§3.5.3).
- **Explicit wire sort key**: every row carries `sortKey: { statusRank?: number; sortAt: number; paneKey: string }` and every group carries `groupSortKey: { hasNeedsYou: 0 | 1; latestAt: number; groupKey: string }` so cross-host k-way merges use the exact same ordering keys as the server (§3.3.3).

**Response shape**:
```ts
type AgentsListPageResult = {
  revision: number
  /** True if sinceRevision fell off the server's migration ring buffer; client should offer/perform a clean refresh */
  staleRevision?: true
  /** Bounded delta of rows/groups that changed or crossed sort boundaries since sinceRevision (§3.2.2) */
  migrations?: Array<
    | { kind: 'upsert'; row: AgentListPageRow; groupKey: string; prevGroupKey?: string }
    | { kind: 'remove'; paneKey: string; prevGroupKey?: string }
    | { kind: 'groupPromote'; group: AgentGroupSummary }
  >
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
  /** True when the server stopped packing early to honor the 256 KiB byte budget (§3.2.5) */
  truncatedByBytes?: true
}
```

#### 3.2.2 Consistency Model, Moving Keys, Invalidation & Section Migration

**Why plain keyset pagination + deduplication is insufficient**:
Under descending `sortAt` ordering, a row initially below the cursor (e.g., on page 3) can receive new output and move **above** the cursor while still landing **below** the bottom of page 1 (i.e., in the middle of page 2). When that happens:
- Continuing from the page-2 cursor will not see it (it moved above the cursor).
- Refreshing page 1 will not see it (it is older than page 1's last row).
- Client-side deduplication only removes duplicates — it **cannot restore an unseen row**. The same gap occurs for groups under `groupBy: 'workspace' | 'project'` when a collapsed group below the group-list cursor jumps above the cursor.

**Consistency contract (revision-bound continuation + bounded migration feed)**:
1. **Monotonic `revision`**: Desktop increments a per-host `listRevision` whenever any agent's membership, `statusRank`, `sortAt`, `unread`, `clearable`, or group-level urgency changes.
2. **Bounded migration ring buffer**: Desktop retains the last **256 revisions** (or 5 minutes, capped at 512 KiB total RAM) of compact change records `{ revision, paneKey, prevGroupKey, nextGroupKey, row | removed }`.
3. **Continuation & refresh carry `sinceRevision`**:
   - Every continuation call (`cursor`) and every live refresh sends `sinceRevision` = the client's last applied `revision` for that host.
   - **Fast path (`revision === sinceRevision`)**: Zero mutations occurred; keyset continuation is strictly complete with zero gaps and zero duplicates.
   - **Bounded drift (`sinceRevision` is in the ring buffer)**: Desktop computes the net changes between `sinceRevision` and current `revision` (collapsed to one entry per affected `paneKey`, filtered by the request's `filterHash`) and returns them in `migrations[]` (subject to the 256 KiB response byte budget; if migrations alone exceed 64 KiB, server sets `staleRevision: true` instead).
   - **Client application of `migrations[]` (including section migration)**:
     - For `upsert`: remove `paneKey` from `prevGroupKey` (if loaded), insert/update `row` in `groupKey` at its sorted position (if `groupKey` is loaded and `row.sortKey` is above or within the loaded frontier of `groupKey`), and update both sections' `totalCount` from `totals`.
     - For `remove`: remove `paneKey` from `prevGroupKey` and decrement count.
     - For `groupPromote`: move or insert the promoted group header into the loaded group list at its new `groupSortKey` position.
   - **Hard invalidation (`staleRevision: true`)**: If the client was idle/offline long enough that `sinceRevision` fell off the ring buffer (or migrations exceeded budget):
     - Cursor continuation is **invalidated** (`nextCursor` is not advanced on stale assumptions).
     - If the user is near the top of the list, the client resets cleanly to page 1.
     - If the user is scrolled deep down, the client preserves the visible rows, disables stale continuation, and surfaces the floating `"List changed · Refresh"` pill (or inline `"List updated · Tap to reload"` footer) so the user explicitly reloads cleanly from page 1 without silent holes.

- **Regression scenario (Point 1 — unseen moving row & moving group)**:
  1. Host has 80 `Done` agents sorted by `sortAt DESC`. Client loads page 1 (rows 1–25, `revision: 10`) and page 2 (rows 26–50, `cursor` at `sortAt=500`).
  2. Before page 3 is fetched, agent `X` (previously row 65, `sortAt=300`) updates to `sortAt=600` (landing at rank 32 — below page 1's floor `sortAt=750`, above page 2's cursor `sortAt=500`), bumping desktop to `revision: 11`.
  3. Client requests page 3 with `{ cursor, sinceRevision: 10 }`. Desktop returns page 3 rows (`< 500`) **plus** `migrations: [{ kind: 'upsert', row: X, groupKey: 'status:done' }]`. Client splices `X` into page 2 at `sortAt=600` (zero lost row, zero duplicate).
  4. Similarly, under `groupBy: 'workspace'`, workspace `W` (previously at group rank 35, below page 1's 20-group cursor) gets a `Needs you` agent. On the next poll or group-page continuation with `sinceRevision: 10`, `migrations` includes `{ kind: 'groupPromote', group: W }`, placing `W` at the top of the loaded groups instead of losing it between page 1 and page 2.
  5. If 300 revisions elapsed while the phone was backgrounded, desktop replies `staleRevision: true`; client refuses to splice page 3 onto an outdated page 2 and prompts/triggers a clean page-1 reload.

#### 3.2.3 `agents.summary` (Home Feed & Tab Badge)

- Returns `{ revision, counts: { needsYou, failed, working, done, idle, total }, activePreview: AgentListPageRow[] /* top 10 needsYou + working */ }` (bounded to ≤ 64 KiB, typically ~4–6 KB).
- Feeds `MobileHomeScreen.tsx:303` (`agentsBadge`) and `MobileHomeFeedTab.tsx:141` (`Active` strip) without downloading all 2,950 agents on app launch.

#### 3.2.4 Home Bots Data Ownership & Prerequisites for `omitAgents`

Home Bots (`mobile/src/home/bots/home-bot-rows.ts:193, 258-295`) depends on **more than counts and top-10 active previews** from `worktreeInfo[pairedHostId]`:
1. `agentsByHome(worktreeInfo[pairedHostId])` (`:193`) — arbitrary agents running in every bot's home worktree (any status, not just top-10 active).
2. `workersByHome(worktreeInfo[pairedHostId])` (`:259`) — arbitrary worker agents across non-bot worktrees mapped via `worktreeInfo[pairedHostId].rows` and `workspaceLineage`.
3. `byPane` (`:277-291`) — pane membership lookup (`paneKey -> agent`) for every member of every group room.
4. `unreadWorktreeIds` (`:281-291`) — unread status for hidden group-room home worktrees.

**Contract before any client may pass `omitAgents: true` on `worktree.ps`**:
1. **Dedicated replacement RPC (`bots.homeAgentsSnapshot`)**: Ships on desktop (PR 4) returning `{ revision, homeAgentsByWorktreeId, workersByBotHomeId, groupRoomAgentsByPaneKey, unreadBotWorktreeIds }` scoped strictly to bot homes, their workers, and group rooms (bounded payload: only bot-related panes, not thousands of unrelated workspace agents).
2. **Older-host gating**: A mobile client MUST ONLY pass `omitAgents: true` to `worktree.ps` when the host advertises capability for **all three**: `agents.listPage`, `agents.summary`, and `bots.homeAgentsSnapshot`. Against any older desktop, `worktree.ps` is called *without* `omitAgents` so Home Bots and legacy fallback stay 100% intact.
3. **Cache omission semantics**: `HomeWorktreeCounts` (`home-host-worktree-fetch.ts:33-48`) MUST represent an omitted-agents catalog explicitly as `agentsOmitted: true` (with `agents: undefined`), **never** as `agents: []`. Any consumer that requires full `agents` (such as the older-desktop fallback or a host without `bots.homeAgentsSnapshot`) checks `!info.agentsOmitted` and uses a separate TanStack Query key parameter (`{ omitAgents }`) so an omitted-agents cache entry can never be served to a full-agents consumer or misread as "0 agents running".

- **Regression scenario (Point 3 — `omitAgents` & Home Bots)**:
  1. Host has 2 bots (one with 3 workers in separate workspaces and a 4-member group room) plus 940 non-bot agents in `acme-monorepo`.
  2. *Capable desktop*: Mobile fetches `bots.homeAgentsSnapshot` (small bot-scoped reply) and calls `worktree.ps({ omitAgents: true })`. Home Bots renders live bot statuses, worker counts, and group-room pane activity/unread state identically to before; `HomeWorktreeCounts` stores `agentsOmitted: true` (not `agents: []`).
  3. *Older desktop (no `bots.homeAgentsSnapshot`)*: Capability check fails; mobile calls `worktree.ps` without `omitAgents`. Home Bots reads `worktreeInfo[hostId].agents` unchanged; no bot status or group-room member is lost.

#### 3.2.5 Byte & Input Bounds, Delegated Phones, and Server Data Source

**Combined input + serialized byte bounds**:
A row-count cap alone cannot bound serialized size (especially in overview mode where `groups × previewLimit` multiplies row counts and group metadata). Every new RPC enforces both:

| Limit | `agents.listPage` | `agents.summary` | `agents.listWorkers` |
| :--- | :---: | :---: | :---: |
| **Input `limit` max** | 50 rows / 30 groups | fixed (top 10) | 50 workers |
| **Input `previewLimit` max** | 25 rows/group (max 60 total preview rows/reply) | N/A | N/A |
| **Input string caps** | `query ≤ 256`, `groupKey ≤ 256`, `cursor ≤ 1024` | N/A | `parentPaneKey ≤ 256`, `cursor ≤ 1024` |
| **Hard serialized byte budget** | **256 KiB** UTF-8 | **64 KiB** UTF-8 | **128 KiB** UTF-8 |

- **Explicit over-budget behavior**: Desktop tracks running serialized UTF-8 bytes as it packs `migrations[]`, `groups[]`, or `items[]`. Once at least 1 group/item is packed, if adding the next group/item would exceed 256 KiB, desktop **stops packing early**, sets `hasMore: true`, sets `truncatedByBytes: true`, and emits `nextCursor` for the last packed group/item. Within each row, individual fields are already bounded (`title ≤ 200`, `preview ≤ 200`, `workspaceName ≤ 160`, `paneKey ≤ 256`), guaranteeing a single row is ≤ ~1.2 KiB and can never blow the budget alone.
- **Delegated phones (no staged-reply dependency)**: Because `effectiveStagedReplyCapabilities()` (`src/main/runtime/rpc/server/runtime-rpc-staged-replies.ts:75-82`) and `src/main/runtime/mobile-desktop-relay/relayed-phone-frames.ts:42` strip `rpc.staged-reply.v1` for delegated phones, **the 256 KiB hard byte cap guarantees every `agents.*` reply fits comfortably in a single frame on both direct and relayed/delegated connections — never relying on `reply_staged` or `rpc.callInParts`**.
- **Page & summary data source + scan coalescing**:
  - Desktop serves `agents.listPage`, `agents.summary`, and `agents.listWorkers` from a shared `AgentListProjectionCache` built from the host's runtime agent sources + `AgentListPublication` verdicts (`src/main/runtime/workspaces/process-listing/runtime-worktree-agent-rows.ts:80-150`).
  - **Single-flight coalescing**: Concurrent requests (e.g., `agents.summary` + `agents.listPage` on launch, or multiple sections expanding) share one in-flight projection build; the resulting projected array is cached for a short TTL (1.5s) and invalidated immediately on `agentListChanged`, `worktreeRowsChanged`, or `worktreesChanged`.
  - Repeated full process-list scans remain a *conditional risk* to measure on a 4,000-workspace Mac before/during PR 1; if profiling shows projection build time exceeds ~150 ms, an incremental in-memory agent index can back `AgentListProjectionCache` behind the exact same RPC contract.

- **Regression scenario (Point 5 — byte budget & delegated phone)**:
  1. A delegated phone (relayed through a desktop, with `rpc.staged-reply.v1` stripped) requests `agents.listPage({ groupBy: 'workspace', limit: 30, previewLimit: 25 })` against a paired server with 30 workspaces containing max-length titles, branch names, and 200-char previews.
  2. After packing 14 groups (~248 KiB), group 15 would exceed 256 KiB. Desktop stops, returns the 14 complete groups with `hasMore: true`, `truncatedByBytes: true`, and `nextCursor` at group 14.
  3. The reply (~248 KiB << 4 MiB) crosses the desktop relay in one frame with no `reply_too_large` error; the phone's next scroll call resumes cleanly at group 15.

---

### 3.3 Grouping, UI Pagination, and Cross-Host Merging

#### 3.3.1 What "paginate all data" means in the UI

We use **Virtualized `Animated.SectionList` + Collapsible Grouped Sections + Bounded Initial Slices + Inline `"Show more"` / Infinite Scroll**:

1. **Default view (`Group by: Status`)**:
   - `Needs you` (expanded, page 1 up to 25), `Failed` (expanded, up to 15), `Working` (expanded, up to 25), `Done` (expanded, first 10 + inline `Show 25 more · N remaining`), `Idle` (**collapsed by default**, 0 idle rows fetched until tapped; tapping loads 25/page).
2. **Data-grouped views (`Workspace`, `Project`, `Agent`, `Computer`)**:
   - Groups paginate 20 at a time (`onEndReached`).
   - Collapsible headers show flush-left title + count + optional orange `needsYou` badge + trailing right chevron (never a leading left chevron).
   - Groups with `needsYou > 0` (or top 3 most-recent) start expanded with 5 preview rows + inline `Show 25 more · N remaining`; quiet groups start collapsed (0 rows fetched until expanded).
   - **940-agent workspace**: Shows 5 preview rows + `Show 25 more (935 remaining)` + `Search inside <workspace>` action on the same left rail.
3. **Eliminate the 30s full-list re-render**: Move relative time formatting into a `<RelativeTime at={row.timeAt} />` leaf subscribed to `useNow(30_000)` so `buildAgentList` / `SectionList` row props stay referentially stable.

#### 3.3.2 Search & Filter

- Debounced (250 ms) server-side `query` sent to `agents.listPage` across selected/connected hosts.
- Results render as a flat virtualized list (25–30 rows/page, infinite scroll) with total loaded/match count; clearing search restores the cached grouped view.
- Filters (`groupBy`, `unreadOnly`, `showWorkers`, `hostFilter`) are normalized into a canonical `filterHash` bound to both TanStack Query keys and opaque server cursors (§3.3.3).

#### 3.3.3 Cross-Host Merging, Refill Frontier & Stale-Response Handling

When `hostFilter === null` (`All computers`) across multiple paired hosts:
1. **Wire comparison keys & tie-breaks**:
   - Row total order: `(statusRank ASC, sortAt DESC, hostId ASC, paneKey ASC)`.
   - Group total order: `(hasNeedsYou DESC, latestAt DESC, hostId ASC, groupKey ASC)`.
   - Tie-breaking on `(hostId, paneKey)` / `(hostId, groupKey)` guarantees a strict deterministic total order even when two hosts report identical millisecond timestamps.
2. **Grouping modes across hosts**:
   - `desktop`: Each host is its own section; per-host cursors are 100% independent.
   - `workspace` & `project`: Group keys are already host-qualified (`${hostId}:${id}`, `agent-list-model.ts:221, 227`); each group belongs to one host and paginates directly against it.
   - `status`: Client k-way merges rows per status bucket across all connected hosts using the row total order above.
   - **`agent` type** (`agent-list-model.ts:231-234`): Global across hosts (keyed by normalized `formatAgentTypeLabel(agentType)`). Client merges matching agent-type group summaries across hosts (summing `totalCount`, `needsYouCount`, `unreadCount`, taking `max(latestAt)`) and paginates rows inside the merged group using the exact same k-way merge + refill frontier as `status`.
3. **Per-host cursors & strict refill frontier invariant**:
   - For each merged section/group, client maintains per-host state: `{ buffer: AgentListPageRow[], cursor: string | null, hasMore: boolean, status: 'ready' | 'loading' | 'error' | 'offline' }`.
   - **Refill frontier rule**: While building the next merged page of `N` rows, if *any* connected host has `buffer.length === 0 && hasMore === true && status === 'ready'`, the merger **MUST NOT emit a row from another host that could sort after that exhausted host's next row**. Instead, it triggers a refill fetch for the exhausted host(s) before advancing the merged frontier.
   - Only hosts with `hasMore === false`, `status === 'offline'`, or `status === 'error'` are excluded from the frontier; an errored host surfaces a compact inline banner (`"<host> couldn't load more · Retry"`) so the user knows its remaining rows are temporarily omitted and can retry without losing other hosts' rows.
4. **Cursor binding, generations & stale-response handling**:
   - **Filter binding**: Both client cache keys and server cursors embed `filterHash = hash({ groupBy, groupKey, query: query.trim().toLowerCase(), unreadOnly, showWorkers })`. If a cursor's `filterHash` mismatches the request, desktop returns `invalid_cursor` and client resets cleanly to page 1.
   - **Generation guard**: Client increments a monotonic `generation` counter whenever `filterHash`, `hostFilter`, or a host's connection generation changes. Any RPC reply settling for an older `generation` is discarded immediately so slow replies from a previous search/filter never overwrite newer state.

- **Regression scenario (Point 4a — refill frontier, `agent` grouping & stale response)**:
  1. Host A returns 25 `Done` rows (`sortAt: 1000..760`, `hasMore: true`, next row on server is `750`). Host B returns 25 `Done` rows (`sortAt: 700..460`, `hasMore: false`).
  2. After emitting Host A's 25 rows, Host A's buffer is empty with `hasMore: true`. When the user taps `"Show 25 more"`, the refill frontier pauses before emitting Host B's `700`, fetches Host A's page 2 (`750..510`), and emits `750..710` ahead of Host B's `700` — zero out-of-order emission.
  3. Under `All computers` + `groupBy: 'agent'`, both Host A and Host B have `Agent A` rows; they appear under one merged `Agent A` section with combined count and k-way merged pagination.
  4. User types `"mig"` (gen 1, slow) then `"migration"` (gen 2, fast). Gen 2 lands first and renders; when gen 1 lands 200 ms later, the generation guard drops it.

---

### 3.4 Refresh, Live Updates & Bulk Mutation Contracts

#### 3.4.1 Live Updates Without Re-Downloading Everything

- Desktop emits `agentListChanged` / `worktreeRowsChanged` (3s floor).
- **Near top (scroll offset < 120 pt)**: Refetch overview / page 1 with `sinceRevision`, applying `migrations[]` cleanly to any loaded deeper sections.
- **Scrolled down (scroll offset ≥ 120 pt)**: Refetch `agents.summary` (~4 KB) to update badges/counts; if `revision` advanced, show a non-intrusive floating pill (`"Updated · Refresh"`) so scroll position never jumps.
- **Pull-to-refresh**: Resets to page 1 for all connected hosts and redials offline hosts (`use-mobile-home-data.ts:231-240`).

#### 3.4.2 Bulk Mutations (`Mark all read`, `Clear finished`) & Non-Narrowing Fallback

- **Desktop scoped bulk RPCs**:
  - `agentActivity.markAllRead({ filter, section?, upToTimestamp? })`
  - `agentActivity.clearFinished({ filter, section: 'done' | 'all' })`
  - **Cutoff & clearability invariants**: Preserve existing semantics from `src/main/runtime/rpc/methods/workspaces/agent-activity-methods.ts:53-54, 102-110, 123-129`:
    - Desktop stamps `requestedAt = Date.now()` at handler entry and clamps `cutoff = Math.min(params.upToTimestamp ?? requestedAt, requestedAt)` so any turn finishing *after* the user tapped is never marked read or cleared.
    - `clearFinished` evaluates the desktop's `clearable === true` verdict per pane (never clearing active or `Failed` agents when clearing `Done`).
    - Both preserve `applyOrMarkWithoutWindow()` (`agent-activity-methods.ts:45-68`) so headless hosts still apply `windowlessReadPatch` / `activityClearedAtByPaneKey` without rebuilding windowless logic.
- **Older-desktop fallback (no silent scope narrowing)**:
  - When falling back to `worktree.ps` on an older desktop, the phone already holds the **entire matching legacy catalog** in `worktreeInfo[hostId].agents` (the UI only slices it for rendering).
  - Therefore, on older desktops, `Mark all read` and `Clear finished` MUST compute target `paneKeys` over the **full matching legacy catalog** (applying the active `query`/`unreadOnly`/`section` filter, just as `MobileHomeAgentsTab.tsx:85-93` does today) and chunk via existing `sendAgentActivity()` (`PANE_KEYS_PER_REQUEST = 500`, `use-agent-activity-writes.ts:10, 41`), **never** narrowing the action to the 10–25 currently visible rows.
  - If an intermediate host ever supports `agents.listPage` without scoped bulk RPCs, the menu/section action must either be disabled or explicitly labeled `"Clear N loaded"` — never silently claim `"Clear finished"` while acting on a subset.

- **Regression scenario (Point 4b — bulk cutoff & fallback scope)**:
  1. On a new desktop with 484 `Done` agents (10 visible on phone), user taps `Clear` on `Done` at `t=1000`. Agent `Z` finishes at `t=1001` while the RPC is in flight. `agentActivity.clearFinished` clears the 484 clearable `Done` agents with cutoff `<= 1000`, leaves `Failed` agents untouched, and leaves `Z` visible.
  2. On an older desktop without `agents.listPage` (80 `Done` agents in `worktree.ps`, 10 visible via client slicing), user taps `Clear` on `Done`. Client collects all 80 clearable `Done` `paneKeys` from the full legacy catalog and sends them via `agentActivity.clear` — zero silent narrowing to 10 rows.

---

### 3.5 Integration Contracts (Workers, Headless Verdicts, Legacy Freshness, Scroll Adapter, Auth & Optimistic Writes)

#### 3.5.1 Worker Visibility & Pagination

Preserve all three worker display modes from `mobile/src/agents/agent-list-model.ts:112-137`:
- **`showWorkers: false`**: Desktop hides folded children (`verdict.foldedChild === true`, or `depth > 0 && !needsYou` without a verdict) and lists live/unfolded workers at top level.
- **`showWorkers: true` under `groupBy: 'status'`**: Flat mode — every worker is returned under its own status bucket as a top-level row.
- **`showWorkers: true` under non-status groupings (`workspace`, `project`, `agent`, `desktop`)**: Coordinators return `workerCount: number` without embedding `workers[]` inline; any worker with `needsYou` is **also surfaced at top level** so an urgent worker never hides inside a collapsed coordinator (`agent-list-model.ts:134-136`). Tapping a coordinator's `N workers` disclosure fetches `agents.listWorkers({ parentPaneKey, cursor, limit: 25 })` (paged if a coordinator owns >25 workers, bounded to 128 KiB/page).

#### 3.5.2 Headless Unknown-Verdict Semantics

When no desktop window has published `AgentListPublication` (`runtime-worktree-agent-rows.ts:90-91`, `agent-list-rows.ts:110-130`):
- `AgentListPageRow.unread` MUST be `undefined` (omitted), **never** `false` — so the phone shows no bell and no read/unread swipe actions, and `unreadOnly: true` preserves unknown-verdict rows (matching `agent-list-model.ts:104-110`).
- `AgentListPageRow.clearable` is `false` (no clear swipe action).
- Existing windowless fallback in `agent-activity-methods.ts:38-86` (`WINDOWLESS_ERRORS`, `applyOrMarkWithoutWindow`, `windowlessReadPatch`) is preserved as-is for both single-row and scoped bulk RPCs.

#### 3.5.3 Legacy Freshness

When a desktop window verdict is absent (headless or older host), `dotState` is derived from `agentDotState(agent, now)` (`agent-list-rows.ts:120`).
- `agents.listPage` evaluates `dotState` on the **host** using the host's own clock (eliminating phone/desktop clock skew) and includes optional `freshnessExpiresAt?: number` on time-bounded live rows so the client knows when to request a lightweight refresh if no event arrives.
- Connection-level staleness (`stale: true`, dimmed row) remains driven by `!connected || !live` on the phone.

#### 3.5.4 `SectionList` Scroll Adapter

`useMobileHomeTabTitle` (`mobile/src/home/tabs/MobileHomeTabHeader.tsx:33-57`) currently holds `scrollRef = useRef<ScrollViewInstance | null>(null)` and calls `scrollRef.current?.scrollTo({ y: offset, animated: true })` (`:38`).
- React Native's `Animated.SectionList` does **not** expose `.scrollTo({ y })` directly on its ref.
- Extend `useMobileHomeTabTitle` to accept a union/adapter ref (`ScrollViewInstance | SectionList<unknown, unknown>`) that resolves `scrollTo`:
  ```ts
  const responder = 'getScrollResponder' in node ? node.getScrollResponder() : node
  responder?.scrollTo?.({ y: offset, animated: true })
  ```
- This preserves collapsing `PageTitle` behavior (`MobileHomeTabHeader.tsx:41-64`) and pull-to-refresh fold settling (`MobileHomeAgentsTab.tsx:196`) identically on `Animated.SectionList`.

#### 3.5.5 Authorization Boundaries

- All new RPCs (`agents.listPage`, `agents.summary`, `agents.listWorkers`, `agentActivity.markAllRead`, `agentActivity.clearFinished`, `bots.homeAgentsSnapshot`) declare `permission: 'workspace'` (matching `worktree.ps` and `agentActivity.*`) and are allowlisted in `EXECUTION_HOST_METHODS` (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts:15`).
- All projections respect `supportsWorktreeVisibilitySourceDefaults(context)` (`worktree-catalog-methods.ts:35-38`).
- Opaque cursors are treated as untrusted input: validated via Zod (max length, schema, `filterHash` match) and never used to bypass workspace visibility or host authorization.

#### 3.5.6 Optimistic Write Recovery

Preserve `useAgentActivityWrites` (`mobile/src/agents/use-agent-activity-writes.ts:68-144`) token-scoped optimistic overlay and rollback semantics:
- **Single-row `setRead` / `clear`**: Overlay applies immediately via `pendingActivity[rowKey]`. While in flight, the row reflects the optimistic state; on success, client triggers a targeted page-1 / `agents.summary` refresh (with `cancelRefetch: true`) and clears the token only after observers receive the confirmed data (`notifyManager.schedule`). On refusal or timeout, client still refetches authoritative host state, rolls back the token's optimistic overlay, and returns `AgentActivityFailure` (preserving `needsDesktopWindow` handling, `:122-127`).
- **Scoped bulk `markAllRead` / `clearFinished`**: Apply optimistic overlay to loaded matching rows and header counts under a bulk token; on failure/timeout, clear the token and refetch page 1 + `agents.summary` so counts and rows reconcile cleanly with desktop truth.

- **Regression scenario (Point 6 — headless verdicts, worker paging, scroll adapter & optimistic rollback)**:
  1. *Headless host*: No desktop window is open. `agents.listPage` returns rows with `unread: undefined, clearable: false`; toggling `Unread only` keeps them visible; swiping does not offer `Read`/`Clear`.
  2. *Worker paging*: Coordinator `C` has 40 workers under `groupBy: 'workspace'`, one of which is `Needs you`. Initial page shows `C` (`workerCount: 40`) plus the urgent worker surfaced at top level; tapping `40 workers` loads workers 1–25 via `agents.listWorkers` with a `Show 15 more` footer.
  3. *Scroll adapter*: Scrolling `Animated.SectionList` past the 24pt `Agents` title folds the title into `MobileHomeTabHeader`; releasing mid-fold snaps smoothly via `getScrollResponder()?.scrollTo(...)`.
  4. *Optimistic rollback*: User swipes `Mark unread` on a headless host that refuses `unread` with `agent_activity_needs_desktop_window`; optimistic bell appears briefly, then rolls back cleanly on refusal and surfaces the existing desktop-window notice.

---

### 3.6 Compatibility & Preview Safety

#### 3.6.1 Released-Phone Compatibility & Directive-Safe Preview Derivation

**No blanket raw-field truncation on legacy `worktree.ps`**:
- Upstream field bounds already exist in `src/shared/agent-status/contracts/agent-status-field-normalization.ts:8-10, 40` and `src/shared/agent-status/contracts/agent-status-types.ts:225, 325-332`:
  - `prompt`: already bounded at **200 chars** (`AGENT_STATUS_MAX_FIELD_LENGTH`).
  - `toolInput`: already bounded at **160 chars** (`AGENT_STATUS_TOOL_INPUT_MAX_LENGTH`).
  - `lastAssistantMessage`: bounded at **8,000 chars** (`AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH`) and explicitly **not** truncated like `toolInput` (`agent-status-types.ts:163`).
- Raw-truncating `lastAssistantMessage` in `worktree.ps` would break already-released phones in two ways:
  1. **Directive corruption**: `withoutNativeChatVisualDirectiveLines()` (`mobile/src/agents/agent-list-row-text.ts:31-34`) relies on `parseNativeChatVisualDirectiveLine` / `parseNativeChatWebhookDirectiveLine` (`src/shared/native-chat/visuals/native-chat-visual-directive.ts:112-148`), which requires the directive line to end with `}`. Slicing at 240 chars can cut mid-directive and display raw directive syntax in the row preview.
  2. **Broken suffix search**: `agentListEntryMatches()` (`agent-list-row-text.ts:58-70`) searches `lastAssistantMessage` in full; truncating it causes suffix-only searches on released phones to miss matches.
- **Solution**:
  - **Released phones**: Keep all legacy `worktree.ps` raw fields (`prompt`, `toolInput`, `lastAssistantMessage`) completely intact.
  - **New apps (`agents.listPage`)**: Desktop derives a dedicated `preview` string by running the exact shared helpers (`withoutNativeChatVisualDirectiveLines()`, `formatAgentToolPreviewLine()`, single-line collapse) **first**, and only then applying surrogate-safe truncation (`truncatePreservingSurrogates`, ≤ 200 chars).
  - **Suffix search preserved**: Server-side `agents.listPage({ query })` evaluates matches against the **full untruncated** `lastAssistantMessage` (plus `title`, `workspaceName`, `branch`, `repo`, `agentType`, `prompt`), so suffix-only searches continue to match even though only the 200-char `preview` is sent over the wire.

- **Regression scenario (Point 2 — directive-safe preview & suffix search)**:
  1. An agent's `lastAssistantMessage` is 600 chars: 210 chars of prose, a native-chat visual directive line spanning chars 211–285 (`<!-- orca-visual file="perf.html" title="Latency" }`), and a concluding sentence ending with `"ticket-9981"` at chars 580–600.
  2. On a **released phone** reading `worktree.ps`: `lastAssistantMessage` arrives intact; `withoutNativeChatVisualDirectiveLines` strips the directive cleanly and searching `"ticket-9981"` matches.
  3. On a **new phone** reading `agents.listPage`: `preview` arrives already stripped of the directive and surrogate-safe truncated to ≤ 200 chars (zero leaked directive syntax), and searching `"ticket-9981"` via `agents.listPage({ query: 'ticket-9981' })` matches server-side against the full message.

#### 3.6.2 New App + Older Desktop Fallback

- On the first `agents.listPage` call per connection, if desktop replies `method_not_found` (`isMobileMethodUnavailableError`), cache `desktopSupportsAgentPaging = false` for that connection (`bridge-client-reply-in-parts.ts:21-26, 79-83`).
- Fall back to `worktreeInfo[hostId].agents` from `worktree.ps` (never sending `omitAgents: true`), feeding the **exact same virtualized `Animated.SectionList` + collapsible groups + client-side slicing** UI, while keeping bulk actions scoped to the full matching legacy catalog (§3.4.2).

---

### 3.7 Alternatives Considered & Recommendation

| Option | Mechanism | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **Alt A: Client-only virtualization + slicing** | Keep `worktree.ps` as-is; swap `ScrollView` → `SectionList` + collapsible groups + client `"Show more"`. | Zero desktop changes; smallest PR (~500 LOC); works on all desktop versions. | Does **not** fix ~10–11 MB initial download, ~1.3 MB/3s delta amplification on the 940-agent workspace, high parse heap, or >4 MiB failures on delegated paired hosts. Still needs an app release. |
| **Alt B: Server-side staged snapshot paging** | Desktop builds full sorted/grouped agent list once, holds it in memory for 60s under a handle, phone reads `(handle, offset, limit)`. | Frozen snapshot across pages; trivial offset math. | Holds per-phone RAM on desktop; expires after 60s idle (jarring resets mid-read); breaks on socket close/reconnect; cannot cross desktop relays for delegated phones without relay changes; every filter/search allocates another snapshot. |
| **Recommended: Revision-aware keyset-paginated `agents.listPage` + virtualized `SectionList` + client fallback** | Desktop serves byte-bounded (≤ 256 KiB) pages via keyset cursor + bounded `sinceRevision` migration delta; mobile renders virtualized collapsible `Animated.SectionList` with strict cross-host refill frontier and falls back to Alt A on older desktops. | Fixes **both** wire/delta cost and render/memory cost; bounded server memory (small ring buffer, no per-phone full snapshots); works in single frames over relays for delegated phones; handles moving keys without silent gaps; survives reconnects cleanly. | Larger total diff (~1,850–2,350 LOC across 4 PRs); requires `bots.homeAgentsSnapshot` before `omitAgents: true` can shrink `worktree.ps`. |

**What evidence would disprove this recommendation?**
1. **Desktop scan latency**: If profiling on a 4,000-workspace Mac shows building the coalesced `AgentListProjectionCache` takes >400 ms per invalidation, desktop needs an incremental in-memory agent index before `agents.listPage` is fast enough under frequent agent updates.
2. **Migration ring-buffer churn**: If active hosts routinely exceed 256 revisions within a few seconds of scrolling (triggering frequent `staleRevision: true` resets), the ring buffer needs time-windowed coalescing per `paneKey` or a larger revision window.
3. **Cross-host clock skew**: If multi-host k-way merge under `All computers` + `Status` produces confusing interleaving across hosts with skewed clocks, `All computers` should default to `groupBy: 'desktop'` instead of merging across hosts.

---

## 4. Failure Modes & Mitigations Summary

| Failure mode | Mitigation |
| :--- | :--- |
| **1. Moving keys & section migration** | Monotonic `revision` + bounded `sinceRevision` migration ring buffer delivers rows/groups that crossed the cursor between pages; `staleRevision: true` invalidates continuation cleanly instead of leaving silent holes (§3.2.2). |
| **2. Duplicate or missing rows** | Client merges pages and `migrations[]` through a `Map` keyed by `${hostId}:${paneKey}` (newest revision wins); refill frontier prevents bypassing an exhausted host whose next row sorts earlier (§3.3.3). |
| **3. Reconnect mid-scroll** | Keyset cursors are stateless across sockets; loaded pages stay rendered (`stale` while offline); on reconnect, page 1 + `sinceRevision` refresh reconciles without resetting scroll offset (or prompts reload if `staleRevision: true`). |
| **4. Paired host offline / partial failure** | Per-host independent queries; offline/errored host renders its own `Offline · seen X ago` or inline `Retry` banner without blocking connected hosts (§3.3.3). |
| **5. Very large single workspace (940 agents)** | Workspace group previews 5 rows + `Show 25 more` + `Search inside <workspace>`; `Idle` collapsed by default (0 fetched); 256 KiB hard byte cap ensures every page fits one frame even on delegated phones (§3.2.5). |

---

## 5. HTML Mockup

Interactive static HTML mockup (invented data only, dark-mode Orca mobile palette from `mobile/src/theme/mobile-theme.ts:8-119`, zero external network loads):

- **Path**: `docs/mobile-agents-pagination-mockup.html`
- **UX rules enforced**:
  - **No leading left chevrons** before row or section labels; titles stay flush-left, chevrons trail on the right.
  - **No zig-zag right-heavy second rows**: stacked lines share the same left rail at full width; pagination footers use a balanced single row with primary action on the left rail and quiet remaining count trailing right.
- **No UX changes required for D1 revision**: All six D1 review items were protocol, data-ownership, and integration-contract corrections; the visual layout and interactive flows in the mockup remain unchanged.

---

## 6. Revised Implementation Size Estimate & PR Split

Total estimated scope (after dropping legacy `worktree.ps` raw truncation and adding `sinceRevision` migrations, 256 KiB byte-budget packing, `agents.listWorkers`, `SectionList` scroll adapter, and `bots.homeAgentsSnapshot`): **~1,850–2,350 changed lines across ~28–36 files**. Because this exceeds 1,000 lines and spans desktop and app-release boundaries, it **should be split into 4 focused PRs**:

| PR | Ships with | Est. LOC | Est. files | Scope |
| :--- | :--- | :---: | :---: | :--- |
| **PR 1: Desktop paginated Agents RPCs** | Desktop | ~500–650 | 8–10 | `agents.listPage` (keyset cursor, `filterHash`, 256 KiB byte budget, `sinceRevision` migration ring buffer, directive-safe `preview`, single-flight `AgentListProjectionCache`), `agents.summary`, `agents.listWorkers`, scoped `agentActivity.markAllRead` / `clearFinished` (preserving `applyOrMarkWithoutWindow` & request-time cutoff), `EXECUTION_HOST_METHODS` allowlist, contract tests. Leaves legacy `worktree.ps` untouched. |
| **PR 2: Mobile virtualized `SectionList` + scroll adapter + client slicing** | App release | ~450–550 | 6–8 | Replace `ScrollView` with `Animated.SectionList` in `MobileHomeAgentsTab.tsx`; extend `useMobileHomeTabTitle` with `SectionList` `getScrollResponder()` scroll adapter; collapsible group headers; per-section `"Show more"`; `<RelativeTime>` leaf; preserve full-catalog bulk action scope on legacy `worktree.ps` data. |
| **PR 3: Mobile `agents.listPage` integration, k-way merge & fallback** | App release | ~550–700 | 8–10 | Wire `agents.listPage`, `agents.listWorkers`, `agents.summary`; cross-host k-way merge with strict refill frontier & global `agent`-type grouping; `sinceRevision` migration & `staleRevision` handling; generation-guarded stale-response suppression; scoped bulk writes + optimistic rollback; older-desktop fallback to PR 2. |
| **PR 4: Home Bots snapshot RPC + `worktree.ps({ omitAgents: true })`** | Desktop + App | ~350–450 | 6–8 | Ship `bots.homeAgentsSnapshot` on desktop (bot-home agents, bot workers, group-room `byPane`, `unreadBotWorktreeIds`); migrate Home Bots to consume it; enable `worktree.ps({ omitAgents: true })` with `agentsOmitted: true` cache discriminator only when desktop advertises all required capabilities. |
| **Total** | 1 Desktop + 2 App + 1 Follow-up | **~1,850–2,350** | **~28–36** | Each PR stays ~350–700 lines and is independently shippable and revertible. |
