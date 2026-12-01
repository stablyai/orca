# Design D5 (Narrowed Scope): Show Deleted When Proven Absent; Prune Later

Revision D5 implements the narrowed owner-approved scope (**B: Show Deleted when proven; prune later**).

- **In scope**: When delete preflight proves a workspace is absent from its repo's git worktree list and host filesystem, show the row as `Deleted` (green check, no second line) in `WorkspaceCleanupRunStep`, include it in the variant B header counts, emit no error toast and no new toast, and settle its attempt-owned queued delete state. Unproven absence keeps the current row and error copy.
- **Deferred to a follow-up item**: Pruning `workspaceCleanupScan.candidates`, cached scan snapshots (`orca-workspace-cleanup-scan.json`), catalog rows / `fetchWorktrees`, dismissals and viewed marks, and twin-safe survivor/pruning coordination.

## D1-D4 Blocker Triage Under Narrowed Scope

| Previous Blocker                                                                                                                                                                                                | Status in D5         | Reason                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **D1-B1 / D2-1,2,10 / D3-E1,E8** (Strict single routed git read, no `ENOENT` on `repo.path`, repo continuity, raw+rewritten paths, non-absolute/malformed rejection, host-namespace `lstat` requiring `ENOENT`) | **APPLIES — CLOSED** | Directly governs whether absence is proven before showing `Deleted`.                                                                                                                             |
| **D1-B2,B3 / D2-3 / D3-E5** (Wire validator before re-stamping, producer ownership, one finalizer for desktop/RPC/web stream+unary, per-chunk isolation, fail-closed hostless/omitted-coverage defaults)        | **APPLIES — CLOSED** | Directly governs fail-closed transport and preflight proof of absence.                                                                                                                           |
| **D1-B5 / D2-8 / D3-E6** (Per-row queue admission, `queueOwnerId`, bidirectional bare <-> qualified key drift, early refusal / late-ancestor / unmount settlement)                                              | **APPLIES — CLOSED** | `alreadyGone` skips `removeWorktree`, so queued delete state must still settle safely.                                                                                                           |
| **D2-11 / D3-E10** (Variant B localized header copy across dialog, run card, status chip; completion check at presentation boundary; test updates)                                                              | **APPLIES — CLOSED** | Part of the approved variant B results view.                                                                                                                                                     |
| **D1-B4 / D2-4,7 / D3-E4,E9** (Snapshot pruning/invalidation, renderer catalog teardown, `fetchWorktrees` catalog refresh)                                                                                      | **DEFERRED**         | Pruning of snapshots and catalog is explicitly deferred to a follow-up item.                                                                                                                     |
| **D2-6 / D3-E2** (Publication-ordered staleness fence for pruning `workspaceCleanupScan.candidates`)                                                                                                            | **DEFERRED**         | D5 does not prune `workspaceCleanupScan.candidates`; no stale prune can occur.                                                                                                                   |
| **D1-B6 / D2-5,9 / D3-E3,E7** (Twin-safe dismissal/viewed pruning, `hasUncoveredHosts` for shared marks, cross-call survivor tracking)                                                                          | **DEFERRED**         | D5 keeps `alreadyGoneIdentities` separate from `removedIds`/`removedIdentities` in the store pruning block, so dismissals, viewed marks, scan candidates, and twin-survivor logic are untouched. |

## Problem and Root Cause

In `WorkspaceCleanupDialog`, when a selected workspace disappears between the browse scan and delete preflight:

1. `useWorkspaceCleanupRemoval` / `useWorkspaceCleanupUnverifiedRemoval` marks rows `phase: 'queued'` in `deleteStateByWorktreeId`, starts a run in `useWorkspaceCleanupRunStore`, and calls `startWorkspaceCleanupBackgroundRemoval` -> `removeWorkspaceCleanupCandidates`.
2. `preflightWorkspaceCleanupCandidates` rescans targeted `worktreeIds` via `scanWorkspaceCleanupHosts`.
3. `evaluateWorkspaceCleanupPreflight` (`workspace-cleanup-removal-targets.ts:253-255`) hits `if (!candidate)` and returns `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }` (`"Workspace no longer exists."`).
4. `removeWorkspaceCleanupCandidates` records a failure, causing `WorkspaceCleanupRunStep` to show red `"Couldn't delete"` / `"Workspace no longer exists."`, firing an error toast, and blocking parent deletion via ancestor skips.

## Narrowed Design

### 1. Host-Authoritative Absence Proof (Applies: E1, E8)

- **Single routed strict read**: Add `listRepoWorktreeGraphStrict(repo, options)` in `src/main/workspaces/catalog/repo-worktrees.ts` via `listRoutedRepoWorktrees(repo, options, listWorktreeGraphSharedStrict)` (`worktree-scan-cache.ts:188`). For targeted scans (`targetWorktreeIds !== undefined`), `listCleanupGitWorktrees` runs this **one** routed strict read inside `withWorkspaceCleanupTimeout` and derives both the unfiltered presence set (retaining create-preparation registrations and prunable git-registered worktrees) and the visible targeted worktrees (`filterVisibleWorktrees` + `annotateSparseCheckoutStatus` only on matched targeted rows — no second read).
- **No `ENOENT` on `repo.path`**: Any error from strict listing (including `ENOENT`, `EACCES`, corrupt `.git`, timeout, abort) counts as uncovered (`handleRepoWorktreeListError` -> `scan.errors`) and emits zero `absentTargets`.
- **Repo-continuity verification**: Before emitting `absentTargets` for `repo`, require `repo.path` to be absolute, match the main worktree entry in the strict graph (canonical path), and pass `git rev-parse --git-common-dir` matching `repo.path`'s own git common dir. Mismatch or error -> emit zero `absentTargets`.
- **Path matching & malformed rejection**: Reject any target whose `splitWorktreeIdForFilesystem(worktreeId)` has empty `repoId`, empty `worktreePath`, or non-absolute `worktreePath` (rejecting `"repoId::"` and relative paths). Keep both raw and `preserveFolderUpgradeWorktreePath`-rewritten paths plus their `canonicalWorktreePath` forms in the presence set; any match or ambiguity counts as **present**.
- **Definitive host-namespace `lstat`**: For a target absent from the unfiltered strict graph, run `lstat(targetWorktreePath)` in the same host filesystem namespace (if the repo uses a WSL/non-direct namespace where host `lstat` cannot inspect the target namespace reliably, fail closed and emit no absence proof). Emit in `absentTargets` **only** when `lstat` rejects with `ENOENT`. Any existing path or non-`ENOENT` error fails closed.
- **Always uncovered**: Folder repos (`isFolderRepo`), disconnected SSH repos (`route.kind === 'ssh'`), repos excluded by `visibleRepos`, and prunable git-registered worktrees (remain in the strict graph -> stay on `git-status-error` / `Delete anyway`).

### 2. Wire Validation, Transport-Captured Owner & Fail-Closed Preflight (Applies: B2, B3, E5)

- Extend `WorkspaceCleanupScanResult` with `absentTargets?: readonly WorkspaceCleanupAbsentTarget[]` (`{ worktreeId: string; executionHostId?: ExecutionHostId }`).
- Implement one shared pure finalizer `finalizeWorkspaceCleanupScanResult(raw, { requestedIds, ownerHostId, expectedProducerHostId })` called at every final-result boundary:
  - Desktop IPC (`scanWorkspaceCleanupHosts` local leg)
  - Runtime RPC (`scanRemoteHost`)
  - Paired web `scanStream` (`kind === 'result'` frame) and unary `workspaceCleanup.scan` fallback (`web-workspace-cleanup-api.ts`)
- Progress frames (`kind === 'progress'`) and cached snapshot reads (`getCachedScan`) strip `absentTargets` and never authorize absence.
- **Pre-restamp validation rules (fail closed)**:
  - Must be an array with `length <= requestedIds.size` and `length <= WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT`, with no duplicate `worktreeId`s; otherwise discard all `absentTargets` from that leg.
  - Each entry must have a valid non-empty `repoId` + absolute `worktreePath` present in `requestedIds` for that exact leg and chunk, and producer `executionHostId` matching `expectedProducerHostId` (preserving serving-local vs nested-SSH separation).
  - Run contradiction checks against raw pre-restamped `candidates` and `errors` for that producer host: reject if `worktreeId` appears in `candidates` or `repoId` appears in `errors`.
  - After validation, re-stamp with the dispatch-captured canonical `ownerHostId` (`normalizeExecutionHostId`).
- **Per-chunk isolation & fail-closed defaults**:
  - `preflightWorkspaceCleanupCandidates` chunks `targets` into `chunkTargets` (`<= WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT`) and evaluates each chunk against only that chunk's validated `provenAbsentIdentities` (never unioned across chunks).
  - Hostless targets (`normalizeExecutionHostId(target.executionHostId) === null`) and direct calls omitting `provenAbsentIdentities` are **never** `alreadyGone`.
  - STA-4343 host-identity mismatch guard (`workspace-cleanup-removal-targets.ts:273-278`) stays `{ ok: false, failure }`.

### 3. Outcome Mapping Without Pruning

- In `WorkspaceCleanupRemoveResult` (`workspace-cleanup-removal.ts`), add optional `alreadyGoneIdentities?: string[]` (kept **separate** from `removedIds` / `removedIdentities`):
  - When `preflight.ok && preflight.alreadyGone`:
    - Do **not** call `removeWorktree`.
    - Add `preflight.identity` to `alreadyGoneIdentities` (NOT to `removedIds` / `removedIdentities`).
    - Settle the row's attempt-owned queued delete state via `clearQueuedWorktreeDeleteState` (Section 4).
  - Because `removedIds` / `removedIdentities` contain only actually-removed rows, the store's pruning block (`workspaceCleanupScan.candidates`, `workspaceCleanupDismissals`, `workspaceCleanupViewedCandidates`, persisted dismissals) and snapshot/catalog/twin behavior are completely untouched for `alreadyGone` rows.
- In `startWorkspaceCleanupBackgroundRemoval` (`workspace-cleanup-background-removal.ts`):
  - `result.failures.length === 0` already invokes `onRowRemoved(candidate)` -> `useWorkspaceCleanupRunStore.markRowsDeleted(runId, attempts, [identity])` -> renders green `✓ Deleted` with no second line and increments `deleted`!
  - Does not push to `failedCandidates`, so ancestor-skip checks do not falsely block parent deletion.
  - `showWorkspaceCleanupRemovalResultToasts` sees no failure for the row -> no error toast, no new success toast.
- In `useWorkspaceCleanupRemoval` / `useWorkspaceCleanupUnverifiedRemoval`:
  - `browseAttempt.settle(result)` clears `alreadyGoneIdentities` from `rowFailures` and `deletionPhaseByIdentity` (and deselects them from `selectedIds` via `onDeselect`), leaving `workspaceCleanupScan.candidates` untouched until the follow-up pruning item.

### 4. Attempt-Fenced Queue Settlement (Applies: B5, E6)

- Add `queueOwnerId?: string` to `WorktreeDeleteState` (`worktree-delete-state-types.ts`).
- `markWorktreesQueuedForDeletion(worktrees, ownerId?)` returns a per-row admission map `ReadonlyMap<string, { admitted: boolean; writtenKey: string }>`:
  - Admits a row only when no active `'deleting'` state or other owner's `'queued'` state exists at the computed key or its bare/qualified counterpart; otherwise returns `admitted: false` without mutating state.
- Add `clearQueuedWorktreeDeleteState(worktreeId, executionHostId, ownerId, writtenKey?)` in `worktree-delete-state.ts`:
  - Checks literal `writtenKey`, literal host-qualified key, and literal bare key separately (closing bidirectional bare <-> qualified key drift).
  - Deletes a key **only** when `entry.isDeleting && entry.error === null && entry.phase === 'queued' && entry.queueOwnerId === ownerId`.
- Pass `queueOwnerId` and per-row admission (`admitted`, `writtenKey`) through acquisition, dispatch (`removeWorkspaceCleanupCandidates`), promotion (`markWorktreesDeleting` clears `queueOwnerId`), provisional ancestor skip & late redispatch (`createPostBatchLateSettlementReporter` preserves or reacquires admission), early refusal (`beginHostQualifiedRemoval`), `onError` / cancel, and dialog unmount (store clear runs unconditionally regardless of `mountedRef.current`). Obsolete or unadmitted attempts never clear newer state.

### 5. Variant B Header Copy Across All 3 Consumers (Applies: D2-11, E10)

- Add `components.workspace.cleanup.done.allDeletedTitle` (`"Deleted {{count}} workspaces"`, `allDeletedTitle_one` / `defaultValue_one: "Deleted {{count}} workspace"`) to `en.json` and locale catalog.
- Keep the `phase === 'finished'` check at the presentation boundary across all 3 consumers (`WorkspaceCleanupRunStep`, `WorkspaceCleanupRunCardContent`, `WorkspaceCleanupStatusChip` accessible label + tooltip).
- In `getWorkspaceCleanupRunFinishedTitle(t, { deleted, total, failed })`: return `allDeletedTitle` when `failed === 0 && deleted === total`, and existing `singleTitle` / `title` (`Deleted {{deleted}} of {{total}} workspace(s)`) when `failed > 0`.
- Update existing `workspace-cleanup-run.test.tsx` assertions for all-deleted runs (`'Deleted 3 workspaces'`) while retaining `'Deleted 2 of 3 workspaces'` for partial failures.

## Performance

- **I/O & IPC**: One routed strict git read per targeted repo (coalesced via `readSharedRawWorktreeGraph`), plus one `lstat` only for targets absent from the git graph. Zero new IPC channels and zero snapshot/disk writes for `alreadyGone` rows.
- **CPU & memory**: Wire validation is O(N) per chunk (`<= 500`), O(1) per lookup.
- **Subscriptions & UI**: Zero new store subscriptions, timers, or listeners.

## Required D5 Test Matrix (Fail-First)

1. **Git authority**:
   - Strict listing failure (non-zero exit, corrupt `.git`, `EACCES`, timeout, abort) and `ENOENT` on `repo.path` -> NOT `alreadyGone`.
   - Unfiltered strict graph retains create-preparation registrations and prunable git-registered worktrees -> stay present, NOT `alreadyGone`.
   - Unregistered directory still on disk (`lstat` succeeds) or `lstat` returns `EACCES` -> NOT `alreadyGone`; `lstat` returning `ENOENT` with verified repo continuity -> `alreadyGone`.
   - Replacement repo at `repo.path`, folder-upgrade rewritten path, Windows/WSL alias, relative/malformed `"repoId::"` ID, folder repo child, disconnected SSH with no metadata -> fail closed.
   - Single routed read used (no strict + lenient double read).
2. **Wire & host isolation**:
   - Shared finalizer across desktop IPC, runtime RPC, paired web stream + unary fallback: pre-restamp contradiction checks, serving-local vs nested-SSH producer separation, duplicate/oversized/malformed/out-of-request rejection, transport-captured canonical host ID.
   - Progress frames and cached snapshots never authorize absence.
   - Old peer omitting `absentTargets`, `method_not_found`, paused/unreachable host, hidden repo, multi-chunk where chunk 2 fails -> NOT `alreadyGone`.
   - Hostless target, omitted coverage, STA-4343 mismatch guard -> fail closed.
3. **No premature pruning & queue lifecycle**:
   - `alreadyGone` does NOT mutate `workspaceCleanupScan.candidates`, `workspaceCleanupDismissals`, `workspaceCleanupViewedCandidates`, `worktreesByRepo`, or call `removeWorktree` / `recordRemovalSnapshotPrune` / `dismiss`.
   - Queue admission (`admitted: true/false`), bidirectional bare <-> qualified key drift, `queueOwnerId` isolation against sidebar `'deleting'`, error states, `Delete anyway` retries, early refusal, provisional ancestor skip & late redispatch, and dialog unmount.
4. **Run outcome & UX**:
   - Mixed-batch counts, variant B header across `WorkspaceCleanupRunStep`, `WorkspaceCleanupRunCardContent`, and `WorkspaceCleanupStatusChip` (`Deleted 1 workspace`, `Deleted 4 workspaces`, `Deleted 3 of 4 workspaces`), red banner only when `failed > 0`, no error toast for gone rows, no new success toast.
   - Gone child with live parent (parent proceeds); failed child with gone parent (ancestor skip holds).
   - Built fixtures in light, dark, and 360px narrow across empty, 1, 4, and 20+ (scrolling) rows, verifying mouse/keyboard reachability and 16px inner edges.
