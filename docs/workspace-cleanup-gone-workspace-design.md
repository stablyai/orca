# Design D2: Treat Already-Gone Workspaces as Deleted in Workspace Cleanup

Revision D2 addresses all blocking findings (B1-B6) and P3 notes from D1 (`2601e82aba7`), and incorporates the approved variant B header copy.

## Problem and Root Cause

In `WorkspaceCleanupDialog`, a user selects workspaces from `workspaceCleanupScan.candidates` and deletes them. The results view (`WorkspaceCleanupRunStep`) shows each row's outcome.

When a workspace is removed from its repo's git worktree list _after_ the browse scan and _before_ delete preflight runs:

1. `useWorkspaceCleanupRemoval` (or `useWorkspaceCleanupUnverifiedRemoval`) marks the targeted rows as `phase: 'queued'` in `deleteStateByWorktreeId`, starts a run in `useWorkspaceCleanupRunStore`, and calls `startWorkspaceCleanupBackgroundRemoval` -> `removeWorkspaceCleanupCandidates`.
2. `preflightWorkspaceCleanupCandidates` (`src/renderer/src/store/slices/workspace-cleanup/workspace-cleanup-removal-targets.ts`) rescans targeted `worktreeIds` via `scanWorkspaceCleanupHosts`.
3. `evaluateWorkspaceCleanupPreflight` (`workspace-cleanup-removal-targets.ts:253-255`) hits `if (!candidate)` and returns `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }` (`"Workspace no longer exists."`).
4. `removeWorkspaceCleanupCandidates` appends that failure to `failures` instead of `removedIds` / `removedIdentities`:
   - `workspaceCleanupScan.candidates` is not pruned, so the stale row stays in the browse list.
   - `WorkspaceCleanupRunStep` renders the row as `status: 'failed'` (`"Couldn't delete"` and `"Workspace no longer exists."` in red) and decrements the deleted count.
   - `WorkspaceCleanupRunCard` shows `"N couldn't be deleted."` in red.
   - `showWorkspaceCleanupRemovalResultToasts` shows `toast.error("Workspaces not removed: N", { description: "Workspace no longer exists." })`.
   - `startWorkspaceCleanupBackgroundRemoval` adds the row to `failedCandidates`, which can block deleting a parent workspace in the same batch.

## Approved Behavior (Variant B)

- When delete preflight **proves** a workspace is absent from its repo's git worktree list:
  - The row stays in `WorkspaceCleanupRunStep` with `status: 'deleted'` (green check, `"Deleted"`, no failure second line), so batch counts add up.
  - Header copy (`getWorkspaceCleanupRunFinishedTitle` in `workspace-cleanup-run-view.ts`):
    - When nothing failed (`failed === 0`, i.e. `deleted === total`): `"Deleted {{count}} workspaces"` (singular `"Deleted {{count}} workspace"` for 1).
    - When any real failure exists (`failed > 0`): `"Deleted {{deleted}} of {{total}} workspaces"` (singular `"Deleted {{deleted}} of {{total}} workspace"` for `total === 1`), unchanged from today.
  - The red failed-count banner (`"{{count}} couldn't be deleted."`) shows only when `counts.failed > 0`.
  - No error toast is shown for the gone workspace, and no new success toast is added.
  - The row is pruned from `workspaceCleanupScan.candidates`, persisted scan/space snapshots, renderer catalog/surfaces (twin-safe), and dismissals/viewed marks (twin-safe).
  - No pre-delete state is added to `CandidateRow` (gone workspaces are not in the browse scan).
- Real failures (workspace still exists and `removeWorktree` fails, repo scan error, git-status error, risk escalation, live agent started, disconnected/unreachable host, host-identity mismatch, or any unproven absence) keep their exact current behavior and copy.
- **Prunable worktrees**: A worktree whose directory was removed on disk while its registration remains in `git worktree list` is still returned by `listWorktreesSharedStrict` and therefore remains a candidate on the existing `git-status-error` / `Delete anyway` path. Absent from `git worktree list` does not imply "nothing remains on disk", and we do not prune git metadata or branches for proven-absent targets.

## Design Addressing B1-B6

### B1 (P1): Strict Git Worktree Listing & Missing-Repo Proof Semantics

Today `listCleanupGitWorktrees` (`src/main/ipc/workspace-cleanup/workspace-cleanup-worktree-listing.ts`) calls `listRepoWorktrees`, which delegates to `listWorktreeGraph` (`worktree-scan-cache.ts:129-156`) and swallows non-abort git errors to `[]`.

Change:

- For targeted scans (`targetWorktreeIds !== undefined`), `listCleanupGitWorktrees` uses a strict routed listing (`listWorktreesSharedStrict` from `worktree-scan-cache.ts:160`) instead of lenient `listWorktrees`.
- **Which cases prove absence**:
  1. `listWorktreesSharedStrict(repo.path, ...)` resolves cleanly (exit 0) -> authoritative set of git-registered worktrees for `repo` (including prunable worktrees). Any targeted `worktreeId` for `repo` not in that set is proven absent.
  2. `listWorktreesSharedStrict(repo.path, ...)` rejects with `ENOENT` AND `stat(repo.path)` confirms `ENOENT` (the repo root directory itself no longer exists on the host filesystem) -> proves all targeted worktrees of `repo` are absent.
- **Which cases do NOT prove absence (fail closed)**:
  - Any other git failure (non-zero exit, corrupt `.git` / `isNotGitRepositoryError`, lock error, `EACCES`, `EIO`, timeout, abort). These reject and flow into `handleRepoWorktreeListError` -> `scan.errors` (`repoScanFailure`), emitting zero absence proofs.
  - Repo absent from `visibleRepos` (e.g. hidden because served by its own `orcad`, or unknown repo ID).
  - Folder repos (`isFolderRepo(repo)`).
  - Disconnected SSH repos (`route.kind === 'ssh'`).
  - Malformed `worktreeId`s.

### B2 (P1): Per-Target, Per-Chunk Absence Coverage Emitted by the Listing Process

Replace host-level `scannedHostIds` with explicit per-target absence proofs emitted by the process that actually listed the repo:

- Extend `WorkspaceCleanupScanResult` (`src/shared/workspace-cleanup/workspace-cleanup.ts`) with an optional field:
  ```ts
  export type WorkspaceCleanupAbsentTarget = {
    worktreeId: string
    executionHostId?: ExecutionHostId
  }
  ```
  `absentTargets?: WorkspaceCleanupAbsentTarget[]`
- In `scanRepoWorkspaces` (`src/main/ipc/workspace-cleanup/workspace-cleanup-scan.ts`):
  - Only when `targetWorktreeIds` is defined, `!repoIsFolder`, `route.kind !== 'ssh'`, and strict listing succeeded (or confirmed `ENOENT` repo root):
    - Build `presentIds = new Set(mergedWorktrees.map((w) => w.id))`.
    - For each `worktreeId` in `targetWorktreeIds` where `getRepoIdFromWorktreeId(worktreeId) === repo.id` and `!presentIds.has(worktreeId)`, append `{ worktreeId, executionHostId: route.hostId }` to `absentTargets`.
  - Every other case emits no `absentTargets` entry:
    - Hidden/unlisted repos (`visibleRepos` filter) -> never scanned -> not emitted.
    - Remote `ownsWorktree` filter or early return (`workspace-cleanup-host-scan.ts:113-121`) -> not emitted.
    - Disconnected SSH repo (including with no metadata in `workspace-cleanup-disconnected-ssh.ts:31-48`) -> `route.kind === 'ssh'` returns early -> not emitted.
    - Folder-repo children without `includeAllWorkspaces` -> `repoIsFolder` skips absence proof -> not emitted.
    - Malformed IDs -> skipped by `getTargetWorktreeIdsByRepo` -> not emitted.
    - `method_not_found`, abort, timeout, paused/old host -> `absentTargets` is omitted/empty -> not emitted.
    - `listUnreachableHostCandidates` -> emits blocked candidates, never `absentTargets`.
    - Multi-chunk scans: in `preflightWorkspaceCleanupCandidates`, each chunk is scoped to its own `chunkTargets` (`targets.slice(start, start + WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)`). Each chunk's `evaluateWorkspaceCleanupPreflight` receives ONLY that chunk's `provenAbsentIdentities` (never unioned across chunks), so a host succeeding on chunk 1 and failing on chunk 2 cannot mark chunk 2 targets absent.
- In `scanWorkspaceCleanupHosts` (`src/renderer/src/store/slices/workspace-cleanup/workspace-cleanup-host-scan.ts`):
  - Local leg: canonicalize each local `absentTarget`'s host ID: if the window is a paired web client (`pairedEnvId = getPairedWebClientEnvironmentId(state)`), rewrite `'local'` (or omitted) to `toRuntimeExecutionHostId(pairedEnvId)`; otherwise normalize to `LOCAL_EXECUTION_HOST_ID` (preserving explicit `'ssh:...'` if ever present).
  - Remote leg (`scanRemoteHost`): stamp `executionHostId: host.hostId` on every `absentTarget` returned by that remote server (matching `candidates` and `errors`).

### B3 (P1): Fail-Closed Defaults & Host ID Canonicalization

- Remove all fail-open defaults in `evaluateWorkspaceCleanupPreflight`:
  - A hostless target (`normalizeExecutionHostId(target.executionHostId) === null`) is **never** `alreadyGone`; it returns `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }`.
  - `provenAbsentIdentities` defaults to an empty `ReadonlySet<string>` (`EMPTY_IDENTITIES`). Any direct call that omits coverage sees an empty set and **never** returns `alreadyGone: true`.
  - Canonicalize both target host IDs and `absentTargets` host IDs via `normalizeExecutionHostId` (plus paired-web-client `'local' -> runtime:<envId>` resolution) before building `getWorkspaceCleanupHostIdentity(hostId, worktreeId)`.
  - Return `{ ok: true, alreadyGone: true, target, identity }` **only** when:
    1. `!repoScanFailure`
    2. `canonicalTargetHostId !== null`
    3. `provenAbsentIdentities.has(targetIdentity)`
  - Keep the STA-4343 host-identity mismatch guard at `workspace-cleanup-removal-targets.ts:273-278` returning `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }`.

### B4 (P2): Idempotent, Host-Qualified, Twin-Safe Reconciliation for `alreadyGone`

In `removeWorkspaceCleanupCandidates` (`src/renderer/src/store/slices/workspace-cleanup/workspace-cleanup-removal.ts`), partition preflight outcomes into:

- `alreadyGoneTargets` (`preflight.ok && preflight.alreadyGone`)
- `targetsToRemove` (`preflight.ok && !preflight.alreadyGone`)
- `failures` (`!preflight.ok`)

**Execution order (critical for mixed same-ID batches)**:
Reconcile all `alreadyGoneTargets` **before** iterating `targetsToRemove`:

1. Prune `alreadyGone` identities from `state.workspaceCleanupScan.candidates` first (so `resolveSameIdSurvivingHostId` during a subsequent live twin's `removeWorktree` does not treat the already-gone row as a survivor or active host).
2. For each `alreadyGone` target (`{ worktreeId, hostId, identity }`):
   - **Snapshot prune**: `await recordRemovedWorktreeSnapshotPrune({ worktreeId, hostId, snapshotPruneBatchId: options?.snapshotPruneBatchId })`. This prunes persisted `orca-workspace-cleanup-scan.json` and workspace-space snapshots so the row does not resurrect on next open. (`recordRemovedWorktreeSnapshotPrune` safely no-ops on paired web clients where `recordRemovalSnapshotPrune` is undefined and catches errors.)
   - **Host-scoped draft retirement**: `retireRemovedWorktreeCommitDrafts(worktreeId, hostId)`.
   - **Twin check**: compute whether a same-ID twin survives on another host (checking `resolveSameIdSurvivingHostId(get(), worktreeId, hostId, ignoreWorkspaceCleanupScanSurvivors)` and `preflightIdentitiesByWorktreeId` excluding `alreadyGone` identities and scheduled live-twin removals):
     - **If a same-ID twin survives**: call `dropConfirmedHostRow(set, worktreeId, hostId, survivingHostId, ignoreWorkspaceCleanupScanSurvivors)`. This removes only the confirmed host's catalog row (`worktreesByRepo`, `detectedWorktreesByRepo`), retires its host-scoped activity stamps, and shifts `activeWorkspaceExecutionHostId` away from the gone host if active — preserving shared tabs, terminals, and drafts for the surviving twin.
     - **If no same-ID twin survives**: call `tearDownRemovedWorktreeRendererState({ set, get, worktreeId, hostId, requiredExecutionHostId: hostId, beforeRemoval })` (with `beforeRemoval` captured via `findWorktreeOnConfirmedHost`), plus `forgetHugeRepoWarningDismissalsForWorktrees([worktreeId])` and `forgetWorktreeSleepIntent(worktreeId)`. This cleanly tears down stale catalog rows, tabs, terminals, and drafts without calling `removeWorktree`, `forgetLocal`, ephemeral VM destruction, or git branch/metadata pruning.
   - Add `worktreeId` to `removedIds` and `identity` to `removedIdentities`.
3. Then proceed to `targetsToRemove` (live twins), which now see an accurate catalog and scan state.

### B5 (P2): Queued Delete-State Cleanup (Key Drift, Ownership, Cancel/Error Audit)

Today `markWorktreesQueuedForDeletion` writes under `getWorktreeDeleteStateKey(state, worktreeId, hostId)`, which returns the bare `worktreeId` if a legacy hostless record exists in `worktreesByRepo`, or `hostId::worktreeId` otherwise. If that legacy record leaves `worktreesByRepo` mid-preflight, `clearWorktreeDeleteState` computes the host-qualified key and misses the bare key. In addition, a late settlement must not clear a newer retry or sidebar queue.

Change:

- Add optional `queueOwnerId?: string` to `WorktreeDeleteState` (`worktree-delete-state-types.ts`) and optional `ownerId?: string` parameter to `markWorktreesQueuedForDeletion` (stamped when writing `phase: 'queued'`) and a companion `clearQueuedWorktreeDeleteState(worktreeId, executionHostId, ownerId)` action on the worktree slice (`worktree-delete-state.ts`):
  - Checks both `getWorktreeDeleteStateKey(s, worktreeId, executionHostId)` AND, when `executionHostId` is present, the bare key `worktreeId` if `entry.executionHostId === executionHostId` (eliminating key drift when a legacy record leaves `worktreesByRepo`).
  - Only deletes an entry when `entry.isDeleting && entry.error === null && entry.phase === 'queued'` AND `(ownerId === undefined || entry.queueOwnerId === ownerId)`. Never clobbers `phase: 'deleting'`, an error state, or a queued entry owned by a newer retry / sidebar delete.
- Both `useWorkspaceCleanupRemoval` and `useWorkspaceCleanupUnverifiedRemoval` mint a unique `queueOwnerId` per attempt (e.g. `createBrowserUuid()`), pass it to `markWorktreesQueuedForDeletion`, pass it through `WorkspaceCleanupRemoveOptions.queueOwnerId` (so `removeWorkspaceCleanupCandidates` clears queued state for `alreadyGone` targets with that owner), and use `clearQueuedWorktreeDeleteState(id, hostId, queueOwnerId)` on all failure, settlement, cancel, and `onError` paths (guarded by `browseAttempt.owns(identity)`).

### B6 (P2): Twin-Safe Dismissal and Viewed Pruning

Today `workspace-cleanup-removal.ts:172-209` computes `survivingWorktreeIds` only from `state.workspaceCleanupScan.candidates`, so a same-ID twin absent from the browse scan loses its shared dismissals and viewed marks.

Change:

- Compute `survivingWorktreeIds` from all known survivor sources:
  1. `remainingCandidates` in `state.workspaceCleanupScan?.candidates`
  2. Preflight's `identitiesByWorktreeId` (any discovered identity for `worktreeId` not in `removedIdentities`)
  3. `getWorktreeOperationOwnerHostIds(state, worktreeId)` (any catalog owner host for `worktreeId` whose host-qualified identity is not in `removedIdentities`)
  4. **Uncertainty guard**: if any preflight failure or scan error occurred for `worktreeId` (or a remote host failed/was unreachable during preflight), treat survival on other hosts as uncertain and retain shared dismissal/viewed marks for `worktreeId`.
- Only prune `workspaceCleanupDismissals`, `workspaceCleanupViewedCandidates`, and persisted `window.api.workspaceCleanup.dismiss({ removedWorktreeIds })` for `worktreeId`s not in `survivingWorktreeIds`.

## Alternatives Considered

- **Special-case `"Workspace no longer exists."` in UI/toasts**: Rejected. Leaves stale rows in `workspaceCleanupScan.candidates`, snapshots, catalog, and dismissals, and leaks queued delete state.
- **Map `removeWorktree` `ENOENT` errors to success**: Rejected. Preflight runs before `removeWorktree`; bypassing preflight weakens STA-4343 host-ownership and risk checks, and calling `removeWorktree` or `forgetLocal` unconditionally throws on paired web clients and races sidebar deletions.

## What Evidence Would Disprove This Design

- A git failure, timeout, abort, hidden repo, disconnected SSH repo without metadata, folder child, malformed ID, old/paused host, or chunk-2 failure producing an `absentTargets` entry -> would falsely mark a live workspace `Deleted`.
- A hostless target or direct call omitting `provenAbsentIdentities` returning `alreadyGone: true`.
- A proven-absent workspace reappearing after dialog reopen (snapshot not pruned) or leaving stale catalog rows/tabs/queued delete state.
- A same-ID twin losing its catalog row, tabs, dismissals, or viewed marks when its twin is `alreadyGone` (including when the surviving twin is absent from `workspaceCleanupScan.candidates` or when both are in one batch).
- A prunable git-registered worktree being treated as `alreadyGone` instead of staying on `git-status-error` / `Delete anyway`.

## Performance

- **I/O & IPC**: Targeted preflight already runs `git worktree list --porcelain` once per repo per chunk; switching targeted cleanup from lenient to strict shares the same coalesced `readSharedRawWorktreeGraph` flight (`worktree-scan-cache.ts`) with zero extra git subprocesses. For `alreadyGone` targets, skipping `removeWorktree` avoids git/filesystem teardown IPC; `recordRemovedWorktreeSnapshotPrune` joins the existing `snapshotPruneBatchId` (coalesced flush at batch end).
- **CPU & memory**: `absentTargets` is bounded by `WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT = 500` per chunk; `Set` lookups are O(1).
- **Subscriptions & UI**: Zero new store subscriptions, timers, or listeners.

## Required D2 Verification & Test Matrix (Fail-First)

1. **Failure & scoping cases (must NOT be `alreadyGone`)**:
   - Strict listing failure (non-zero git exit / corrupt `.git` / `EACCES`) vs confirmed `ENOENT` repo root (which IS proven absent).
   - Hidden repo (filtered out of `visibleRepos`) or repo missing from `host.reposById`.
   - `method_not_found`, abort, timeout, paused/old host (omits `absentTargets`).
   - Disconnected SSH repo with no persisted metadata.
   - Folder-repo child without `includeAllWorkspaces`.
   - Malformed `worktreeId`.
   - Multi-chunk scan where chunk 1 succeeds and chunk 2 fails on the same host (chunk 2 targets must NOT be `alreadyGone`).
2. **Fail-closed cases**:
   - Hostless target (`executionHostId: null`) -> never `alreadyGone`.
   - Direct call to `evaluateWorkspaceCleanupPreflight` omitting `provenAbsentIdentities` -> never `alreadyGone`.
   - Paired web client host ID canonicalization (`local` -> `runtime:<envId>`).
   - Host-identity mismatch guard (STA-4343) -> remains failure.
3. **Same-ID twins**:
   - Host A gone, Host B alive -> Host A pruned & reconciled, Host B catalog/tabs/dismissals/viewed preserved.
   - Both Host A (gone) and Host B (alive) in one batch -> Host A reconciled first so Host B's `removeWorktree` does not treat A as survivor/active host.
   - Host B absent from `workspaceCleanupScan.candidates` -> Host B's dismissals/viewed marks still preserved.
4. **Cleanup, counts & header**:
   - Snapshot prune called (`recordRemovalSnapshotPrune`) so row does not resurrect.
   - Mixed-batch counts, header copy (`Deleted 1 workspace` / `Deleted 4 workspaces` when `failed === 0`; `Deleted 3 of 4 workspaces` when `failed > 0`), red banner hidden when `failed === 0`, and no error toast for gone rows.
   - Gone child with live parent (parent proceeds) and failed child with gone parent (ancestor skip still applies when child fails).
5. **Queued delete state**:
   - Host-qualified key, bare key (legacy record leaving `worktreesByRepo` mid-preflight), and `queueOwnerId` ownership.
   - Sidebar `'deleting'` and error states not clobbered; newer `Delete anyway` retry not clobbered by stale settlement.
6. **Prunable git-registered worktree**:
   - Stays a candidate on the existing `git-status-error` / `Delete anyway` path (not `alreadyGone`).
7. **UX fixture verification** (after D2 passes & implementation):
   - `WorkspaceCleanupRunStep` fixture in light and dark themes across empty, 1 row, 4 rows, 20+ rows (scrolls), 360px narrow, mouse + keyboard reachability, 16px inner edges.
