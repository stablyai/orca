# Design: Mobile Agents Tab — Server-Side Pagination & Virtualized Grouped Lists

**Status:** Proposal (source-only design)  
**Author:** Design task (`task_66fb0747549d`)  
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
   - `useHomeBots` (`mobile/src/home/bots/use-home-bots.ts:148`, `home-bot-rows.ts:193, 259`) for bot home chats and workers.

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
5. **Heavy per-row tree**: Each `MobileAgentListRow` (`MobileAgentListRows.tsx:153-365`) mounts `SwipeRowActions` (GestureHandler swipeable + animated containers), `Pressable`, `AgentSpinner`, `MobileAgentIcon` / `MobileBotAvatar`, 3–4 `Text` nodes, optional `Bell`, and optional workers toggle — **~12–18 native views per row**.

### 1.4 Cost at owner scale (4,000 workspaces, 940 agents in one workspace, + paired hosts)

Using the schema in `src/shared/worktree/catalog/runtime-worktree-contracts.ts:38-169` and the synthetic scale fixture in `mobile/src/worktree/catalog/large-catalog-page.test.ts:43-79` (4,030 workspaces, one workspace with 940 agents, ~2,950 total agents):

| Dimension | Current cost at owner scale | Why |
| :--- | :--- | :--- |
| **Initial wire payload** | **~10–11 MB** JSON per full connect (~4–4.5 MB is `agents[]`, ~40%) | `worktree.ps` sends every workspace + full `RuntimeWorktreeAgentRow` (~1.2–1.5 KB/agent including `prompt`, `lastAssistantMessage`, `toolInput`, `activity`, `children`, `subagents`). |
| **Staged-reply round trips** | **11–12 parts** (1 Mi chars each, 6 in flight) | Exceeds 4 MiB frame limit; staged on desktop, joined and parsed whole on phone. |
| **Delta storm (940-agent workspace)** | **~1.3 MB per 3s poll** (up to ~26 MB/min) | Any 1 of 940 agents changing flips the workspace row hash and resends all 940 agents in `rowsFromBase`. |
| **Transient JS heap on parse** | **~50–75 MB** per full read | Joined UTF-16 string (~11–22 MB) + `JSON.parse` object graph (~35–55 MB) + `HomeAgentEntry[]` + `AgentListRow[]`. |
| **Mounted native views** | **~18,000–30,000 views** (for 1,200–2,000 non-idle rows) | Unvirtualized `ScrollView` mounts every section and every row eagerly (~15 views/row). |
| **Tab-switch / render stall** | **~600 ms – 2.5 s** JS + Shadow Tree + UI mount | Synchronous `hostAgents` + `buildAgentList` + eager mount of 1,200–2,000 `SwipeRowActions` rows. |
| **Periodic jank** | **~200–500 ms every 30s** (+ every 3s delta) | `useNow(30_000)` passes new `now` prop to all mounted rows, bypassing `React.memo`. |
| **Search keystroke latency** | **~150–400 ms per keystroke** | Un-debounced `query` scans 8 string fields per agent (`agent-list-row-text.ts:58-70`) and mounts/unmounts hundreds of `ScrollView` rows. |

---

## 2. Comparable Products

Checked against how comparable products handle this (private record kept separately).

---

## 3. Proposed Design

### 3.1 Architecture Overview & Desktop vs. App-Release Split

Because `MobileHomeAgentsTab` is rendered natively in React Native, **UI and client-RPC changes require an app release**, while **desktop RPC additions and payload slimming ship immediately with desktop updates**:

| Layer | Ships with | What it does |
| :--- | :--- | :--- |
| **Desktop Phase 1 (immediate relief)** | **Desktop release only** (helps *already-shipped* apps) | 1. Truncate `prompt`, `lastAssistantMessage`, and `toolInput` in `worktree.ps` agent rows to 240 chars for mobile snapshot pollers (the mobile row only shows 1 line). Cuts `worktree.ps` agent bytes by ~40–55% immediately.<br>2. Add `agents.listPage`, `agents.summary`, and scoped bulk `agentActivity.markAllRead` / `agentActivity.clearFinished` RPCs, allowlisted in `EXECUTION_HOST_METHODS`.<br>3. Support optional `omitAgents: true` on `worktree.ps` for new apps that read agents via `agents.*`. |
| **Mobile App Release** | **App Store / Play Store release** | 1. Replace `ScrollView` in `MobileHomeAgentsTab.tsx` with virtualized `Animated.SectionList`.<br>2. Adopt `agents.listPage` (with automatic fallback to `worktree.ps` client-side slicing on older desktops).<br>3. Collapsible grouped sections with server counts, per-section `"Show more"` + infinite scroll, debounced server search, non-disruptive live refresh, and lightweight `agents.summary` for Home Feed / tab badge. |

### 3.2 Server-Side Paging API (`agents.listPage` & `agents.summary`)

**Transfer mechanism reuse**: Do **not** build a second chunked transfer mechanism. Each page is capped at 15–40 compact rows (~350–450 B/row = **~7–18 KB/page**), roughly 200× below the 4 MiB single-frame limit — so every page fits in one ordinary WebSocket/relay frame, including over relayed paired hosts (`m4 air`, `omarchy`). If a pathological reply ever exceeded 4 MiB, it transparently falls back to existing `reply_staged`.

#### 3.2.1 `agents.listPage`

```ts
type AgentsListPageParams = {
  groupBy: 'status' | 'workspace' | 'project' | 'agent' | 'desktop'
  /** Omitted for top-level grouped overview; set (e.g. 'status:done', 'workspace:<id>') to page inside one group. */
  groupKey?: string
  /** Server-side filters */
  query?: string
  unreadOnly?: boolean
  showWorkers?: boolean
  /** Opaque base64url keyset cursor from previous page */
  cursor?: string
  /** Rows per page (default 25; max 100) or groups per page in overview mode (default 20; max 50) */
  limit?: number
  /** Per-group inline preview cap in overview mode (default 5 for workspace/project/agent, 15-25 for status) */
  previewLimit?: number
}
```

**Sort key stability (stateless keyset pagination)**:
- Every agent row has a deterministic total-order tuple with `paneKey` as the unique tie-breaker:
  - Under `groupBy: 'status'`: `(statusRank ASC, sortAt DESC, paneKey ASC)`
  - Within any non-status group (`workspace`, `project`, `agent`, `desktop`): `(sortAt DESC, paneKey ASC)`
  - Across groups in overview mode: `(hasNeedsYou DESC, latestSortAt DESC, groupKey ASC)`
- The keyset cursor encodes `{ v: 1, key: [/* last row or group sort tuple */] }`.
- **Why stateless keyset over offset or server-held snapshot**:
  - **Zero server memory held per phone** (unlike staged replies which hold up to 64 MiB for 60s and expire on socket close).
  - **No offset drift**: inserting a new agent at the top of `Working` does not shift page 2 of `Done` or cause duplicates/skips.
  - **Survives reconnects and relays**: a cursor issued before a network drop remains valid on the next socket.

**Compact row DTO (`AgentListPageRow`, ~350–450 bytes vs. ~1,400 bytes today)**:
- Carries only what `MobileAgentListRow` needs: `paneKey`, `worktreeId`, `workspaceName`, `repo`, `branch`, `title`, `forked`, `dotState`, `timeAt`, `preview` (pre-computed server-side, ≤ 200 chars), `agentType`, `unread`, `clearable`, `workerCount`, `bot?`, `parentPaneKey?`.
- **Workers lazy-loading**: Coordinators carry `workerCount` and omit nested `workers[]` from the page payload unless the user taps the workers disclosure (fetched via `agents.listWorkers({ parentPaneKey })`, or inlined only when `workerCount <= 3`).

**Response shape**:
```ts
type AgentsListPageResult = {
  revision: number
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
  groups?: Array<{
    groupKey: string
    kind: AgentListSectionKind
    title?: string
    totalCount: number
    needsYouCount: number
    unreadCount: number
    latestAt: number
    items: AgentListPageRow[]
    nextCursor: string | null
    hasMore: boolean
  }>
  /** Populated in single-group drill-down or flat search mode */
  items?: AgentListPageRow[]
  nextCursor: string | null
  hasMore: boolean
}
```

#### 3.2.2 `agents.summary` (Decoupling Home Feed & Tab Badge)

Today, Home Feed's `Active` strip (`MobileHomeFeedTab.tsx:141`) and the Agents tab badge (`MobileHomeScreen.tsx:303`) force the app to download all 4,000 workspaces' agents on app launch even if the user never opens the Agents tab.
- `agents.summary` returns `{ revision, counts: { needsYou, failed, working, done, idle, total }, activePreview: AgentListPageRow[] /* top 10 needsYou + working */ }` (~4–6 KB total).
- Once the new app uses `agents.summary` + `agents.listPage`, `homeWorktreeCountsQuery` can pass `omitAgents: true` to `worktree.ps`, shrinking the Home catalog read by ~40% immediately.

### 3.3 Grouping, Collapsible Sections, and What "Paginate All Data" Means in UI

We recommend **Virtualized `Animated.SectionList` + Collapsible Grouped Sections + Bounded Initial Slices + Inline "Show more" / Infinite Scroll**:

1. **Default view (`Group by: Status`)**:
   - **Needs you** — expanded by default, page 1 up to 25 rows.
   - **Failed** — expanded by default, page 1 up to 15 rows.
   - **Working** — expanded by default, page 1 up to 25 rows.
   - **Done** — expanded by default, page 1 shows **10 rows** + inline footer row `Show 25 more · 478 remaining` (tapping loads the next page of `Done` in place; `Clear` action in header clears all clearable `Done` rows on server).
   - **Idle** — **collapsed by default** (`items: []` on initial load — **0 idle rows transferred**). Header/row shows `Idle · 412` with trailing chevron; tapping expands and fetches page 1 (25 rows) on demand.
2. **Data-grouped views (`Workspace`, `Project`, `Agent`, `Computer`)**:
   - **Group-level pagination**: Groups themselves paginate 20 at a time as the user scrolls (`onEndReached` on `SectionList`).
   - **Collapsible group headers**: Every group header shows `Title` + `count` + optional orange `needsYou` badge + trailing chevron on the right (never a leading left chevron; labels stay flush-left).
   - **Smart initial expansion**: Groups with `needsYou > 0` (plus the top 3 most-recent groups if none need you) start **expanded** with their first **5 rows** + inline `Show 25 more · N remaining` footer. Older/quiet groups start **collapsed** with counts only (0 rows fetched until expanded).
   - **Large single workspace (e.g. 940 agents)**: Shows first 5 rows inline + `Show 25 more (935 remaining)` + a secondary `Search in workspace` / `View all` action on the footer so the user never has to tap "Show more" 38 times to find a specific agent.
3. **Multi-host merging (`All computers`)**:
   - When `groupBy === 'desktop'`, each host is its own section with independent cursors.
   - When `groupBy === 'status'` (default), the app fetches page 1 from each connected host in parallel (~3 × 18 KB ≈ 54 KB) and k-way merges by `(statusRank, sortAt, hostId, paneKey)`. Expanding `"Show more"` in a section fetches the next page only from host(s) whose per-host buffer for that section is exhausted.
   - When `groupBy === 'workspace' | 'project'`, groups are already keyed by `${hostId}:${id}` (`agent-list-model.ts:221, 227`), so each group belongs to exactly one host and paginates directly against that host!
4. **Fix the 30-second re-render storm**:
   - Stop passing `now` through `agentList` into `buildAgentList()`. Instead, format relative timestamps inside a tiny `<RelativeTime at={row.timeAt} />` leaf component subscribed to `useNow(30_000)` so only the 10–15 *visible* virtualized rows update their `2m` text every 30s.

### 3.4 Search, Filter, Refresh, and Live Updates

- **Search**: Debounced 250 ms, sent as `query` to `agents.listPage` on all selected/connected hosts. Results render as a flat virtualized list (30 rows/page, infinite scroll) with a header summary (`"184 matches"`). Clearing search restores the cached grouped sections instantly.
- **Filters (`Unread only`, `Workers`, `Computer`)**: Sent as RPC params; changing any filter resets to page 1 of that cache key (`['agentsPage', hostId, view, query]`).
- **Live updates without re-downloading everything**:
  - Desktop continues emitting `agentListChanged` / `worktreeRowsChanged` (3s floor).
  - **Near top of list (scroll offset < 120 pt)**: Refetch only the overview / page 1 (~18 KB) and merge into loaded state; deeper pages stay cached.
  - **Scrolled down (scroll offset ≥ 120 pt)**: Refetch only `agents.summary` (~4 KB) to keep header counts & tab badge accurate. If `revision` advanced with new urgent/active rows above the viewport, show a non-intrusive floating pill at the top (`"New activity · Refresh"`) — scroll position never jumps unexpectedly.
  - **Pull-to-refresh**: Resets to page 1 for all connected hosts and redials offline hosts (preserving `use-mobile-home-data.ts:231-240`).
- **Bulk actions (`Mark all read`, `Clear finished`)**:
  - New desktop RPCs `agentActivity.markAllRead` and `agentActivity.clearFinished` accept the active filter (`hostFilter`, `section: 'done' | 'all'`, `query?`) so bulk actions act on all matching agents server-side without loading 900 rows onto the phone.
  - Fallback on older desktops: act on currently loaded rows via existing `agentActivity.setRead` / `agentActivity.clear`.

### 3.5 Empty, Error, and Loading States

| State | UI behavior |
| :--- | :--- |
| **Cold initial load** | Grouped card with 4 skeleton rows (matching `MobileAgentListRow` geometry); header, computer picker, and search bar remain interactive. |
| **Expanding a collapsed group / "Show more"** | Inline loading spinner inside the footer row (keeps existing rows visible, no layout jump). |
| **Partial host failure (e.g., `omarchy` offline/error while Mac succeeds)** | Live hosts render normally; offline/errored host renders its own section header with `Offline · seen X ago` or `Couldn't load · Retry` action. |
| **Page-N fetch error** | Inline error row inside that section's footer (`"Couldn't load more · Retry"`); previously loaded pages stay intact. |
| **Empty states** | Preserve all 4 existing states (`MobileHomeAgentsTab.tsx:129-166`): search no-match, no paired hosts, no computer connected, and 0 running agents. |

### 3.6 Backward Compatibility

- **New App + Older Desktop**: On the first `agents.listPage` call per connection, if the desktop replies `method_not_found` (`isMobileMethodUnavailableError`), cache `desktopSupportsAgentPaging = false` for that connection (same pattern as `bridge-client-reply-in-parts.ts:21-26, 79-83`). Fall back to `worktreeInfo[hostId].agents` from `worktree.ps`, feeding the **exact same virtualized `SectionList` + collapsible groups + client-side slicing** UI. Even on older desktops, render time drops from ~1.5s to <60ms.
- **Older App + New Desktop**: Existing `worktree.ps` and `agentActivity.*` contracts remain 100% intact. Desktop's 240-char preview cap for mobile snapshot pollers immediately cuts wire bytes for older apps without any app update.

### 3.7 Alternatives Considered & Recommendation

| Option | Mechanism | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **Alt A: Client-only virtualization + slicing** | Keep `worktree.ps` as-is; swap `ScrollView` → `SectionList` + collapsible groups + client "Show more". | Zero desktop changes; smallest PR (~400 LOC); works on all desktop versions. | Does **not** fix 10–11 MB initial download, ~1.3 MB/3s delta storm on 940-agent workspace, 50–75 MB parse heap, or >4 MiB failures on relayed hosts. Still needs an app release. |
| **Alt B: Server-side staged snapshot paging** | Desktop builds full sorted/grouped agent list once, holds it in memory for 60s under a handle (extending `RuntimeRpcStagedReplies`), phone reads `(handle, offset, limit)`. | Perfectly frozen snapshot across pages; trivial offset math. | Holds per-phone RAM on desktop; expires after 60s idle (jarring resets mid-read); breaks on socket close/reconnect; cannot cross desktop relays without relay changes; every filter/search allocates a new snapshot. |
| **Recommended: Stateless keyset-paginated `agents.listPage` + virtualized `SectionList` + client fallback** | Desktop serves bounded ~18 KB pages via keyset cursor; mobile renders virtualized collapsible `SectionList` with inline `"Show more"` and falls back to Alt A on older desktops. | Fixes **both** wire/delta bytes (~18 KB vs. 11 MB) and render/memory (~20 mounted rows vs. 2,000); zero server snapshot RAM; works through relays (`omarchy`, `m4 air`); survives reconnects cleanly. | Larger total diff (~1,500–1,800 LOC across desktop + mobile); requires k-way merge for `All computers` + `Status` view. |

**What evidence would disprove this recommendation?**
1. **Desktop scan latency**: If profiling on a 4,000-workspace Mac shows `getWorktreePs()` itself takes >400 ms per call even when projecting 25 agents, then `agents.listPage` cannot simply call `getWorktreePs()` per page — desktop would first need a lightweight in-memory agent index updated incrementally on agent status events.
2. **Home Feed coupling**: If Home's Bots/Feed tabs still require full `worktree.ps` *with* all `agents[]` on launch regardless of `agents.summary`, then `agents.listPage` wouldn't save the initial 10 MB download (though it would still eliminate the 1.3 MB/3s Agents-tab delta storm and render jank).
3. **Cross-host clock skew**: If multi-host k-way merge under `All computers` + `Status` produces confusing interleaving across hosts with skewed clocks, `All computers` should default to `groupBy: 'desktop'` instead of merging across hosts.

---

## 4. Failure Modes & Mitigations

| Failure mode | What happens if unhandled | Mitigation in this design |
| :--- | :--- | :--- |
| **1. List changes between pages** (inserts, removals, status transitions) | Offset pagination duplicates rows (on insert above) or skips rows (on removal above); moving an agent from `Working` → `Needs you` leaves stale copy. | Keyset cursor `(statusRank, sortAt, paneKey)` is immune to inserts/removals above the cursor. Page-1 refresh picks up newly promoted urgent agents; deeper pages remain stable until pull-to-refresh. |
| **2. Duplicate or missing rows** | An agent whose `sortAt` updates while paginating could appear on both page 1 (earlier) and page 2 (later), causing duplicate React keys or visual doubles. | Client merges pages through a `Map<string, AgentListPageRow>` keyed by `${hostId}:${paneKey}` (newest revision wins), guaranteeing zero duplicate keys. |
| **3. Reconnect mid-scroll** | Connection drops while user is on page 4; staged-reply handles die on socket close; aggressive refetch wipes scroll position back to top. | Stateless keyset cursors remain valid across sockets. Loaded pages stay rendered (marked `stale` while offline); on reconnect, page 1 + counts refresh silently or via `"New activity"` pill without resetting scroll offset. |
| **4. Paired host offline** (`m4 air` / `omarchy`) | Waiting on an unreachable host stalls `All computers` indefinitely, or hides live Mac agents behind a full-screen error. | Per-host independent queries (`useQueries`). Connected hosts render immediately; offline host shows its own `Offline · seen X ago` section (with last-seen cached rows if any) and redials on pull-to-refresh. |
| **5. Very large single workspace (940 agents)** | Expanding the workspace mounts 940 rows (~14,000 native views) or forces 38 taps of `"Show more"` to find one agent; 1 agent ticking resends 1.3 MB every 3s. | Workspace group previews only 5 rows + `Show 25 more (935 remaining)` + `Search in workspace` action. Under `Status`, idle agents are collapsed (0 fetched) and `Done` loads 10–25 at a time. Server-side `agents.listPage` only serializes the requested slice (~15 KB), never all 940. |

---

## 5. HTML Mockup

Interactive static HTML mockup (invented names only, dark-mode Orca mobile palette from `mobile/src/theme/mobile-theme.ts:8-119`, zero competitor references):

- **Path**: `docs/mobile-agents-pagination-mockup.html`
- **UX rules enforced**:
  - **No leading left chevrons** before row or section labels; group titles and row labels sit flush-left on a consistent vertical rail, with disclosure chevrons trailing on the right (or inline after worker counts).
  - **No zig-zag right-heavy second rows**: stacked lines (title, preview, workspace/agent footer) share the same left rail at full width; pagination footers use a balanced single row with a clear primary action (`Show 25 more`) and quiet remaining count.
- **Interactive states included**:
  1. `Group by: Status` (default: `Needs you`, `Failed`, `Working`, bounded `Done` with `Show more`, collapsed `Idle · 412` loading on demand)
  2. `Group by: Workspace` (featuring the 940-agent workspace with 5-row preview, `Show 25 more`, and `Search in workspace`, plus collapsed quiet workspaces)
  3. `Group by: Computer` (multi-host with 1 offline paired host `linux-box · Offline · seen 14m ago`)
  4. `Search` (server-side debounced flat paged results)
  5. `Loading & Partial Error` (skeletons + per-section retry + non-disruptive live-update pill)

---

## 6. Implementation Size Estimate & PR Split

Total estimated scope: **~1,500–1,850 changed lines across ~24–30 files**. Because this exceeds 1,000 lines and spans independent desktop and app-release boundaries, it **should be split into 4 focused PRs**:

| PR | Ships with | Est. LOC | Est. files | Scope |
| :--- | :--- | :---: | :---: | :--- |
| **PR 1: Desktop `worktree.ps` agent preview cap** | Desktop | ~120–180 | 4–5 | Cap `prompt` / `lastAssistantMessage` / `toolInput` to 240 chars for mobile snapshot pollers; add `omitAgents?: boolean` param to `worktree.ps`. Immediate 40–55% byte reduction for all released apps. |
| **PR 2: Desktop `agents.listPage`, `agents.summary`, & scoped bulk activity** | Desktop | ~450–550 | 7–9 | New RPC schemas, stateless keyset pager, compact `AgentListPageRow` projection, `agents.listWorkers`, scoped `markAllRead`/`clearFinished`, `EXECUTION_HOST_METHODS` allowlist, contract tests. |
| **PR 3: Mobile virtualized `SectionList` + collapsible groups + `<RelativeTime>`** | App release | ~450–550 | 6–8 | Replace `ScrollView` with `Animated.SectionList` in `MobileHomeAgentsTab.tsx`; collapsible group headers (trailing chevron); per-section `"Show more"` footer; decouple 30s `now` tick from row memoization. Works immediately with existing `worktree.ps` data. |
| **PR 4: Mobile `agents.listPage` integration + fallback + Home Feed `agents.summary`** | App release | ~480–580 | 7–9 | Wire `agents.listPage` with multi-host k-way merge, debounced server search, non-disruptive live-update banner, offline-host resilience, older-desktop fallback to PR 3's client slicing, and Home Feed `agents.summary` + `worktree.ps({ omitAgents: true })`. |
| **Total** | 2 Desktop + 2 App | **~1,500–1,860** | **~24–31** | Every PR stays well under 600 lines and is independently shippable and revertible. |
