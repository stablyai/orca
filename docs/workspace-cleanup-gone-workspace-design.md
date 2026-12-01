# Design D3: Treat Proven-Absent Workspaces as Deleted in Workspace Cleanup

Revision D3 addresses every blocking (1-6), P2 (7-10), and P3 (11) item from D2 (`b54833f1`).

**Core shape**: a validated per-request absence observation, an owner-qualified staleness-fenced prune of the cleanup row, and attempt-owned queue settlement. Broader catalog/tab/terminal/draft reconciliation stays with the existing catalog refresh; no second removal lifecycle is built in the renderer.

## Problem and Root Cause

In `WorkspaceCleanupDialog`, when a selected workspace is removed from its repo's git worktree list between the browse scan and delete preflight:

1. `useWorkspaceCleanupRemoval` (or `useWorkspaceCleanupUnverifiedRemoval`) marks targeted rows `phase: 'queued'` in `deleteStateByWorktreeId`, starts a run in `useWorkspaceCleanupRunStore`, and invokes `startWorkspaceCleanupBackgroundRemoval` -> `removeWorkspaceCleanupCandidates`.
2. `preflightWorkspaceCleanupCandidates` (`workspace-cleanup-removal-targets.ts`) rescans targeted `worktreeIds` via `scanWorkspaceCleanupHosts`.
3. `evaluateWorkspaceCleanupPreflight` (`workspace-cleanup-removal-targets.ts:253-255`) hits `if (!candidate)` and returns `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }` (`"Workspace no longer exists."`).
4. `removeWorkspaceCleanupCandidates` records a failure instead of a removal, leaving the stale row in `workspaceCleanupScan.candidates`, showing red `"Couldn't delete"` / `"Workspace no longer exists."` in `WorkspaceCleanupRunStep`, showing an error toast, and marking the row failed for ancestor-skip checks.

## Approved Behavior (Variant B + Fail-Closed UX Rule)

- **Only when absence is proven** by the fail-closed checks below:
  - The row stays in `WorkspaceCleanupRunStep` with `status: 'deleted'` (green check, `"Deleted"`, no failure second line), so batch counts add up.
  - The row is pruned from `workspaceCleanupScan.candidates` (host-qualified, staleness-fenced), so it leaves the browse list.
  - No error toast is shown for it, and no new success toast is added.
  - No pre-delete state is added to `CandidateRow`.
- **When absence is NOT proven** (any git error, unavailable repo root, hidden/unlisted repo, disconnected/unreachable/old/paused/aborted host, folder repo, malformed ID, ambiguous path, hostless target, omitted coverage, or contradictory wire claim):
  - Keep the current row, current error copy, and browse entry; never show `Deleted` for a workspace that might still exist.
- **Real delete failures** (workspace exists and `removeWorktree` fails, risk escalation, live agent, git-status-error, prunable git-registered worktrees) keep their exact current behavior and copy.
- **Header copy** (variant B): when finished with `failed === 0 && deleted === total`, `"Deleted {{count}} workspaces"` (singular `"Deleted {{count}} workspace"`); when finished with `failed > 0`, `"Deleted {{deleted}} of {{total}} workspaces"` (singular for 1). Red banner renders only when `counts.failed > 0`.

## Design Addressing Items 1-11

### 1. Strict Git Authority & No `ENOENT` Absence Proof (Items 1, 2, 10)

- **Remove `ENOENT` on `repo.path` as proof of absence (Item 1)**: an unavailable repo locator (moved root, unmounted volume, network path, WSL/desktop namespace mismatch, `ENOENT`, `EACCES`, corrupt `.git`, timeout, abort) counts as **uncovered** and flows through `handleRepoWorktreeListError` -> `scan.errors`, emitting zero `absentTargets`.
- **Route through established `repo-worktrees` APIs with the unfiltered strict graph (Items 2, 10)**:
  - Add `listRepoWorktreeGraphStrict(repo, options)` in `src/main/workspaces/catalog/repo-worktrees.ts` using `listRoutedRepoWorktrees(repo, options, listWorktreeGraphSharedStrict)` (`worktree-scan-cache.ts:188`). This preserves `assertLocalGitRoute`, local/WSL git options, and `preserveFolderUpgradeWorktreePath(repo, worktrees)`, while using the **raw unfiltered** git worktree graph (so create-preparation registrations and prunable git-registered worktrees are never hidden from the presence set).
  - For targeted scans (`targetWorktreeIds !== undefined`), `listCleanupGitWorktrees` calls `listRepoWorktreeGraphStrict` inside `withWorkspaceCleanupTimeout` for the authoritative presence set (alongside visible candidate listing).
  - **Fail-closed presence checks**:
    - Reject malformed IDs: require `splitWorktreeIdForFilesystem(worktreeId)` to produce non-empty `repoId` AND non-empty `worktreePath` (rejecting `"repoId::"`).
    - Verify the repo root identity: require the main worktree in the strict graph to match `canonicalWorktreePath(repo.path)`; if the root now holds a different checkout or cannot be matched, emit zero `absentTargets`.
    - Build the presence set using both raw `worktreeId` and `canonicalWorktreePath` (covering Windows/WSL path aliases and `preserveFolderUpgradeWorktreePath` alternate paths). If a target matches any entry in raw or canonical form, or cannot be canonicalized, treat it as **present** (never absent).
    - Folder repos (`isFolderRepo(repo)`), disconnected SSH repos (`route.kind === 'ssh'`), and repos excluded by `visibleRepos` never emit `absentTargets`.
    - Prunable git-registered worktrees remain in the strict graph -> stay candidates on the existing `git-status-error` / `Delete anyway` path.

### 2. Wire Validation, Transport-Captured Owner & Per-Chunk Isolation (Items 3, 10)

- Extend `WorkspaceCleanupScanResult` with `absentTargets?: readonly WorkspaceCleanupAbsentTarget[]` (`{ worktreeId: string; executionHostId?: ExecutionHostId }`).
- Validate `absentTargets` as **untrusted wire data** via one shared validator `validateWorkspaceCleanupAbsentTargets(raw, { requestedIds, ownerHostId, candidates, errors })` at every final-result boundary:
  1. **Desktop IPC leg** (`scanWorkspaceCleanupHosts` in `workspace-cleanup-host-scan.ts`): bound to the chunk's `requestedIds`, owner taken from the dispatch-captured local host (`LOCAL_EXECUTION_HOST_ID`, or `toRuntimeExecutionHostId(pairedEnvId)` on paired web).
  2. **Runtime RPC leg** (`scanRemoteHost` in `workspace-cleanup-host-scan.ts`): bound strictly to `worktreeIds` sent on that leg and chunk; owner taken exclusively from `host.hostId` captured at dispatch (never trusted from the wire payload).
  3. **Paired web client** (`src/renderer/src/web/preload-api/workspaces/web-workspace-cleanup-api.ts`): validate on **both** the stream final `result` frame (`readScanStreamFrame`) AND the unary RPC fallback (`workspaceCleanup.scan`), binding owner to the dispatch-captured `toRuntimeExecutionHostId(environmentId)` and bounding to the exact `worktreeIds` sent in `buildScanRpcParams`.
- **Validator rules (fail closed)**:
  - Must be an array with `length <= requestedIds.size` and `length <= WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT`; otherwise discard all `absentTargets` from that leg.
  - Each item must have a valid `worktreeId` (`repoId.length > 0 && worktreePath.length > 0`) present in `requestedIds`; reject malformed or out-of-request items.
  - **Contradiction check**: reject any `worktreeId` that also appears in `candidates` for `ownerHostId`, or whose `repoId` appears in `errors` for `ownerHostId`.
  - Always stamp the single canonical `normalizeExecutionHostId(ownerHostId)` captured at dispatch; reject if unparseable.
- **Per-chunk isolation**: `preflightWorkspaceCleanupCandidates` chunks `targets` into `chunkTargets` (bounded by `WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT`) and evaluates each chunk immediately against ONLY that chunk's validated `provenAbsentIdentities` (never unioned across chunks).
- **Fail-closed defaults**:
  - Hostless targets (`normalizeExecutionHostId(target.executionHostId) === null`) are **never** `alreadyGone`.
  - `provenAbsentIdentities` defaults to an empty `ReadonlySet<string>`; omitting it in direct calls never produces `alreadyGone: true`.
  - STA-4343 host-identity mismatch guard (`workspace-cleanup-removal-targets.ts:273-278`) stays `{ ok: false, failure }`.

### 3. Minimal Owner-Qualified Cleanup Row Prune & Staleness Fence (Items 4, 5, 6)

- **No second renderer removal lifecycle (Item 4)**: for `alreadyGone` targets, do **NOT** call `tearDownRemovedWorktreeRendererState`, `dropConfirmedHostRow`, `removeWorktree`, `forgetLocal`, `cleanupEphemeralVmRuntimesForDeleted`, `purgeOrphanedRuntimeSshProjects`, `retireRemovedWorktreeCommitDrafts`, or `rememberAuthoritativelyRemovedWorktrees`. Preserve live or uncertain tabs, terminals, browser profiles, and drafts; leave broader catalog reconciliation to the existing catalog refresh.
- **Staleness fence (Item 6)**:
  - Capture `observedScanAt` (`preflightScan.scannedAt`) and `approvedCandidate?.fingerprint` for the request.
  - When pruning `state.workspaceCleanupScan.candidates` for an `alreadyGone` identity:
    - Require `state.workspaceCleanupScan.scannedAt <= observedScanAt` (if a newer scan already ran and observed a recreated workspace at that host+path, do NOT prune it).
    - If `approvedCandidate` was provided, require the matching row's `fingerprint === approvedCandidate.fingerprint` (if a recreated workspace replaced it, do NOT prune it).
  - No durable tombstone is written, so a recreated workspace at the same host+path can never be suppressed.
- **Mixed same-ID batch coordination (Item 5)**:
  - `startWorkspaceCleanupBackgroundRemoval` executes one row at a time in path-depth order (`workspace-cleanup-background-removal.ts:195-217`), and direct store callers may pass multiple targets in one call.
  - Because `alreadyGone` only prunes its own host-qualified identity from `workspaceCleanupScan.candidates` (never touching catalog/active host/shared surfaces), and a pending or failed live twin is always treated as a survivor until confirmed removed:
    - If a gone twin settles before its live twin, its cleanup-scan entry is already pruned so it is not treated as a scan survivor.
    - If a live twin runs while its twin is still pending or failed, `removeWorktree` conservatively treats the other host as surviving (no shared-surface loss).
    - For direct multi-target `removeWorkspaceCleanupCandidates` calls, prune `alreadyGone` identities from `workspaceCleanupScan.candidates` before iterating `targetsToRemove`, and only set `ignoreWorkspaceCleanupScanSurvivors` when the other host is confirmed removed/absent (never when pending or failed).

### 4. Conditional Persistence Invalidation (Item 7)

- On desktop local main, add an awaited conditional invalidation IPC `workspaceCleanup:pruneAbsentSnapshotEntries` (`{ entries: { worktreeId, executionHostId, observedScannedAt }[] }`) backed by `workspace-cleanup-scan-snapshot.ts`:
  - Reads `orca-workspace-cleanup-scan.json`; if `snapshot.scannedAt > entry.observedScannedAt`, skips that entry (staleness-fenced against a newer scan that saw a replacement).
  - Otherwise removes only the matching host-qualified `(executionHostId, worktreeId)` row and awaits the atomic snapshot write, returning completion/failure explicitly (unlike fire-and-forget `recordRemovalSnapshotPrune` on unknown/expired batches).
- On paired web clients (where `pruneAbsentSnapshotEntries` is unavailable because the server owns the scan cache), skip local snapshot writes without error; the server's next scan naturally reconciles the cache.

### 5. Attempt-Owned Queue Settlement & Bidirectional Key-Drift Safety (Item 8)

- Add `queueOwnerId?: string` to `WorktreeDeleteState` (`worktree-delete-state-types.ts`).
- `markWorktreesQueuedForDeletion(worktrees, ownerId?)` stamps `queueOwnerId` when writing `phase: 'queued'` and returns the map of written keys (`ReadonlyMap<string, string>` or stored by caller).
- Add `clearQueuedWorktreeDeleteState(worktreeId, executionHostId, ownerId, writtenKey?)` in `worktree-delete-state.ts`:
  - Checks up to three literal keys independently: `writtenKey` (if provided), `composeWorktreeHostIdentity(executionHostId, worktreeId)` (if `executionHostId` present), and bare `worktreeId`. This closes key drift in **both** directions (bare -> qualified and qualified -> bare).
  - Deletes a key **only** when `entry.isDeleting && entry.error === null && entry.phase === 'queued' && entry.queueOwnerId === ownerId`. Never clobbers `phase: 'deleting'`, error states, or a newer retry / sidebar queue.
- Pass `queueOwnerId` and `writtenKey` across **all** paths in `useWorkspaceCleanupRemoval`, `useWorkspaceCleanupUnverifiedRemoval`, `startWorkspaceCleanupBackgroundRemoval`, `createPostBatchLateSettlementReporter` (including deferred/late-ancestor retries), `removeWorkspaceCleanupCandidates`, and early refusal / error / cancel handlers:
  - Promotion to `'deleting'` in `markWorktreesDeleting` overwrites `phase: 'deleting'` without `queueOwnerId`, so a stale queued clear cannot touch an active removal.
  - **Dialog unmount**: `clearQueuedWorktreeDeleteState` runs unconditionally in `onRowFailed`, `onResult`, `onLateResult`, and `onError` (never skipped when `mountedRef.current === false`; only React `setState` stays mounted-guarded).

### 6. Owner Coverage Signal for Twin-Safe Dismissal & Viewed Pruning (Item 9)

- `scanWorkspaceCleanupHosts` returns `hasUncoveredHosts: boolean` (true whenever any remote host leg is skipped, aborted, timed out, paused/unreachable, or returns `method_not_found`, or any scan error occurs).
- `removeWorkspaceCleanupCandidates` computes `survivingWorktreeIds` from:
  1. `remainingCandidates` in `state.workspaceCleanupScan?.candidates`
  2. Preflight's `identitiesByWorktreeId` (excluding `removedIdentities`)
  3. `getWorktreeOperationOwnerHostIds(state, worktreeId)` (excluding `removedIdentities`)
  4. **Real uncertainty signal**: if `hasUncoveredHosts` is true OR any preflight failure / scan error occurred for `worktreeId`, retain shared dismissals and viewed marks for `worktreeId` (preventing a twin absent from both browse scan and catalog from losing its shared marks).

### 7. Variant B Header Copy Across All 3 Consumers (Item 11)

- `getWorkspaceCleanupRunFinishedTitle(t, counts)` (`workspace-cleanup-run-view.ts`) serves `WorkspaceCleanupRunStep`, `WorkspaceCleanupRunCardContent`, and `WorkspaceCleanupStatusChip` (accessible label + tooltip).
- Keep the `phase === 'finished'` check at the presentation boundary (a running run can have `failed === 0`).
- When `failed === 0 && deleted === total`, use distinct localized success keys:
  - `components.workspace.cleanup.done.allDeletedTitle`: `'Deleted {{count}} workspaces'` (`defaultValue_one: 'Deleted {{count}} workspace'`).
- When `failed > 0` (or `deleted < total`), keep existing keys `components.workspace.cleanup.done.singleTitle` / `title` (`'Deleted {{deleted}} of {{total}} workspace(s)'`).
- Update `workspace-cleanup-run.test.tsx` assertions for all-deleted runs (`'Deleted 3 workspaces'`) while retaining `'Deleted 2 of 3 workspaces'` for partial failures.

## Performance

- **I/O & IPC**: Targeted preflight shares the coalesced `readSharedRawWorktreeGraph` flight (`worktree-scan-cache.ts`) with zero extra git subprocesses. Skipping `removeWorktree` for `alreadyGone` targets avoids teardown IPC. Conditional desktop snapshot prune runs once per batch of `alreadyGone` entries (bounded by batch size) and awaits a single atomic write.
- **CPU & memory**: `absentTargets` validation is O(N) bounded by `WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT = 500` per chunk; `Set` lookups are O(1).
- **Subscriptions & UI**: Zero new store subscriptions, timers, or event listeners.

## Required D3 Test Matrix (Fail-First)

1. **Git authority**:
   - Strict listing failure (non-zero git exit, corrupt `.git`, `EACCES`, timeout, abort) -> NOT `alreadyGone`.
   - `ENOENT` on `repo.path` -> uncovered, NOT `alreadyGone`.
   - Unfiltered strict graph retains create-preparation registrations and prunable git-registered worktrees (both stay present, NOT `alreadyGone`).
   - Repo root holding a different checkout, folder-upgrade alternate paths, Windows/WSL path aliases, folder repo child, disconnected SSH with no metadata, malformed `"repoId::"` ID -> fail closed.
2. **Wire & host isolation (including old/new peers & chunk boundaries)**:
   - Desktop IPC, runtime RPC, and paired web stream + unary fallback validate `absentTargets`, enforce transport-captured canonical host ID, reject oversized / malformed / out-of-request / contradictory claims.
   - Old host omitting `absentTargets`, `method_not_found`, paused/unreachable host, hidden repo / missing from `host.reposById` -> NOT `alreadyGone`.
   - Multi-chunk scan where chunk 1 succeeds and chunk 2 fails on the same host -> chunk 2 targets NOT `alreadyGone`.
   - Hostless target, direct call omitting `provenAbsentIdentities`, paired web host ID canonicalization, STA-4343 host-identity mismatch guard -> fail closed.
3. **Races**:
   - Workspace recreated at same host+path with newer scan (`scannedAt > observedScanAt`) or different fingerprint -> staleness fence blocks prune.
   - Late settlement after timeout or newer attempt -> does not clobber newer retry or sidebar state.
   - Same-ID twins: A gone + B alive; both in one batch (either order); pending/failed live twin stays survivor; B absent from both browse scan and catalog with uncovered host -> B's dismissals/viewed marks preserved.
4. **Persistence & queue lifecycle**:
   - Desktop conditional snapshot prune awaits completion, prunes stale entry, skips when snapshot is newer; paired web skips cleanly without error.
   - Queue ownership: written key + literal qualified & bare keys in both drift directions (bare -> qualified and qualified -> bare); `queueOwnerId` prevents clobbering sidebar `'deleting'`, error states, or `Delete anyway` retries; late-ancestor retry passes `queueOwnerId`; dialog unmount does not drop queued-state cleanup.
5. **Run outcome & UX**:
   - Mixed-batch counts, variant B header across `WorkspaceCleanupRunStep`, `WorkspaceCleanupRunCardContent`, and `WorkspaceCleanupStatusChip` (`Deleted 1 workspace`, `Deleted 4 workspaces`, `Deleted 3 of 4 workspaces`), red banner only when `failed > 0`, no error toast for gone rows, no new success toast.
   - Gone child with live parent (parent proceeds); failed child with gone parent (ancestor skip holds).
   - Built fixture renders in light, dark, and 360px narrow widths across empty, 1, 4, and 20+ (scrolling) rows, verifying mouse/keyboard reachability and 16px inner edges.
