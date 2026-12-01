# Design D4: Treat Proven-Absent Workspaces as Deleted in Workspace Cleanup

Revision D4 shrinks the surface area per the D3 review recommendation and closes every item (E1-E10) from D3 (`a2b4c0e2`).

**Core shape**:

1. A host-authoritative absence result produced by the scan owner (and used by that scan owner to reconcile its own cache — no new renderer-authorized IPC).
2. Attempt-fenced queue settlement with per-row admission.
3. Publication-ordered cleanup-row pruning.
4. Existing owner-scoped catalog refresh for sidebar reconciliation (no second renderer removal lifecycle).

## Problem and Root Cause

In `WorkspaceCleanupDialog`, when a selected workspace disappears between the browse scan and delete preflight:

1. `useWorkspaceCleanupRemoval` / `useWorkspaceCleanupUnverifiedRemoval` marks rows `phase: 'queued'` in `deleteStateByWorktreeId`, starts a run in `useWorkspaceCleanupRunStore`, and calls `startWorkspaceCleanupBackgroundRemoval` -> `removeWorkspaceCleanupCandidates`.
2. `preflightWorkspaceCleanupCandidates` rescans targeted `worktreeIds` via `scanWorkspaceCleanupHosts`.
3. `evaluateWorkspaceCleanupPreflight` (`workspace-cleanup-removal-targets.ts:253-255`) hits `if (!candidate)` and returns `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }` (`"Workspace no longer exists."`).
4. `removeWorkspaceCleanupCandidates` records a failure, leaving the stale row in `workspaceCleanupScan.candidates`, showing red `"Couldn't delete"` / `"Workspace no longer exists."` in `WorkspaceCleanupRunStep`, firing an error toast, and blocking parent deletion via ancestor skips.

## Approved Behavior (Variant B + Fail-Closed UX Rule)

- **Only when absence is proven** by the fail-closed host checks below:
  - The row stays in `WorkspaceCleanupRunStep` with `status: 'deleted'` (green check, `"Deleted"`, no failure second line), so batch counts add up.
  - The row is pruned from `workspaceCleanupScan.candidates` (owner-qualified, publication-ordered), so it leaves the browse list.
  - No error toast is shown for it, and no new success toast is added.
  - No pre-delete state is added to `CandidateRow`.
- **When absence is NOT proven**: keep the current row, current error copy, and browse entry; never show `Deleted` for a workspace that might still exist.
- **Real delete failures** (workspace exists and `removeWorktree` fails, risk escalation, live agent, git-status-error, prunable git-registered worktrees) keep their exact current behavior and copy.
- **Header copy (variant B)**: when finished with `failed === 0 && deleted === total`, `"Deleted {{count}} workspaces"` (singular `"Deleted {{count}} workspace"`); when finished with `failed > 0`, `"Deleted {{deleted}} of {{total}} workspaces"` (singular for 1). Red banner renders only when `counts.failed > 0`.

## Design Addressing E1-E10

### E1 & E8: Single Routed Strict Read, Repo Continuity, Path Aliases, and Host-Namespace `lstat`

- **Single routed strict read (E8)**: Add `listRepoWorktreeGraphStrict(repo, options)` in `src/main/workspaces/catalog/repo-worktrees.ts` via `listRoutedRepoWorktrees(repo, options, listWorktreeGraphSharedStrict)` (`worktree-scan-cache.ts:188`). For targeted scans (`targetWorktreeIds !== undefined`), `listCleanupGitWorktrees` performs this **one** routed strict read inside `withWorkspaceCleanupTimeout` and derives both:
  1. The authoritative unfiltered presence set (retaining create-preparation registrations and prunable git-registered worktrees).
  2. The visible targeted worktrees (applying `filterVisibleWorktrees` and `annotateSparseCheckoutStatus` only to the matched targeted worktrees — no second lenient read).
- **Repo-continuity verification (E1)**: Before emitting any `absentTargets` for `repo`:
  - Require `repo.path` to be absolute and match the main worktree entry in the strict graph (comparing canonical paths).
  - Verify affirmative repo identity via `git rev-parse --git-common-dir` matching `repo.path`'s own git common dir (rejecting a replacement checkout or symlinked unrelated repo). If unavailable or mismatched, emit zero `absentTargets`.
- **Raw + rewritten path matching and non-absolute rejection (E1)**:
  - Reject any target `worktreeId` whose `splitWorktreeIdForFilesystem(worktreeId)` yields an empty `repoId`, empty `worktreePath`, or non-absolute `worktreePath` (never resolve relative paths against process `cwd`).
  - Keep **both** raw and `preserveFolderUpgradeWorktreePath`-rewritten paths (and their `canonicalWorktreePath` forms) in the presence set. Any match in raw, rewritten, or canonical form counts as **present**. Ambiguous or non-canonicalizable paths fail closed as present.
- **Definitive target-path absence check in the same host namespace (E1)**:
  - An unregistered directory on disk may still hold files. For a target absent from the unfiltered strict graph, check `lstat(targetWorktreePath)` in the same host filesystem namespace (if the repo uses a WSL/non-direct namespace where host `lstat` cannot inspect the target namespace reliably, fail closed and emit no absence proof):
    - Emit the target in `absentTargets` **only** when `lstat` rejects with `ENOENT`.
    - If the path exists on disk or `lstat` fails with any error other than `ENOENT` (`EACCES`, `EIO`, `ENOTDIR`, etc.), fail closed and do NOT emit absent.
- **Uncovered cases (emit zero `absentTargets`)**: `ENOENT` on `repo.path`, any git error/timeout/abort, folder repos (`isFolderRepo`), disconnected SSH repos (`route.kind === 'ssh'`), repos filtered out of `visibleRepos`, and prunable git-registered worktrees (which remain in the strict graph and stay on `git-status-error` / `Delete anyway`).

### E2: Publication-Ordered Staleness Fence (No `scannedAt` or `fingerprint` Fences)

- Do **not** fence on wall-clock `scannedAt` or `fingerprint`, and do **not** call `invalidateWorkspaceCleanupScanProgress()` for `alreadyGone`-only settlements (which would cancel newer in-flight broad scans).
- Instead, use monotonic **scan-publication ordering** inside `workspace-cleanup-scan-progress.ts`:
  - Every broad scan already receives a monotonic `scanToken` from `beginWorkspaceCleanupScan()`. Track `latestPublishedScanToken` (updated on `finalizeWorkspaceCleanupScan`) and an in-memory `prunedBeforeScanTokenByIdentity: Map<string, number>` (keyed by canonical host-qualified identity).
  - Capture `observedScanToken = getCurrentWorkspaceCleanupScanToken()` at preflight **dispatch** (before awaiting host scans).
  - When an `alreadyGone` preflight settles:
    - If `latestPublishedScanToken > observedScanToken` (a newer broad scan has already published after this preflight started), **do not** prune `state.workspaceCleanupScan.candidates` (the fresher positive scan supersedes the older observation).
    - Otherwise, record `prunedBeforeScanTokenByIdentity.set(identity, Math.max(prev, observedScanToken))` and prune only that canonical host-qualified identity from `state.workspaceCleanupScan.candidates`.
  - In `enqueueWorkspaceCleanupProgress` and `finalizeWorkspaceCleanupScan`:
    - For any scan with `scanToken <= prunedBeforeScanTokenByIdentity.get(identity)` (an older in-flight scan started before the absence observation), filter `identity` out of progress frames and final candidates so it cannot resurrect the pruned row.
    - For any **newer** scan (`scanToken > observedScanToken`) that positively reports `identity`, clear `prunedBeforeScanTokenByIdentity.delete(identity)` and publish the recreated row normally.
  - Apply the same publication check to shared-mark pruning: if a newer scan already published (`latestPublishedScanToken > observedScanToken`), do not prune shared marks for that worktree ID.

### E3 & E7: Owner-Qualified Survivor Evidence & Precise `hasUncoveredHosts`

- **Precise `hasUncoveredHosts` (E7)**: `scanWorkspaceCleanupHosts` computes `hasUncoveredHosts: boolean` as `true` **only** when:
  - Any dispatched remote leg fails, times out, aborts, returns `method_not_found`, or is unreachable/paused; OR
  - Any known remote environment/host that could own a requested `worktreeId` was omitted before dispatch (e.g. disconnected/removed environment); OR
  - Any `scan.errors` entry was returned on any leg.
  - A connected remote host whose `ownsWorktree` filter yields `worktreeIds.length === 0` (normal early return) does **not** set `hasUncoveredHosts = true`.
- **Carry owner-qualified survivor & uncertainty evidence across one-row calls and late settlement (E3)**:
  - Replace boolean `ignoreWorkspaceCleanupScanSurvivors` with an owner-qualified `confirmedRemovedHostIds?: ReadonlySet<ExecutionHostId>` (containing **only** hosts proven removed or proven absent in this batch — never pending/failed twins and never masking a 3rd host).
  - `WorkspaceCleanupRemoveResult` carries optional per-row `survivingHostIdsByWorktreeId?: ReadonlyMap<string, ReadonlySet<ExecutionHostId>>` (from preflight's `identitiesByWorktreeId` excluding removed identities) and `hasUncoveredHosts?: boolean`.
  - `startWorkspaceCleanupBackgroundRemoval` (and `createPostBatchLateSettlementReporter`) accumulates per-`worktreeId` `{ confirmedGoneHosts, knownSurvivingHosts, uncertain }` across its sequential single-row calls and passes `confirmedRemovedHostIds` into each subsequent `removeCandidates` call.
  - Both `resolveSameIdSurvivingHostId` (catalog/surface preservation) and dismissal/viewed pruning exclude a host **only** when it is in `confirmedRemovedHostIds`, and retain shared surfaces and shared marks whenever any surviving host exists OR `uncertain || hasUncoveredHosts` is true.

### E4 & E8: Scan-Owner Self-Reconciliation of Cached Snapshots (No New IPC, No Unnecessary Rewrites)

- **Drop the renderer-authorized snapshot-invalidation IPC completely (E4)**.
- Instead, the **scan owner** (desktop main in `workspace-cleanup.ts`, and remote/paired-web server in `workspace-cleanup-scan-method.ts`) reconciles its **own** cached scan snapshot immediately after a targeted `scanWorkspaceCleanup` produces non-empty `result.absentTargets`:
  - Runs on the same serialized snapshot queue as `persistWorkspaceCleanupScanResult` in `workspace-cleanup-scan-snapshot.ts` (so it cannot race a concurrent broad-scan persist or erase a fresher row).
  - Checks whether the cached snapshot actually contains any of `result.absentTargets` and whether `snapshot.scannedAt <= result.scannedAt` (same host clock, same process).
  - If none of the absent entries exist in the cached snapshot (or the snapshot is newer), **skips disk I/O completely** (avoiding a full-file sidecar rewrite per gone row, solving E8).
  - Otherwise, removes only the matching entries and awaits the single atomic write before returning the scan result.
  - Works uniformly for desktop local, remote runtime servers, and paired web (both stream and unary RPC) with zero new IPCs and zero untrusted renderer inputs.

### E5: Wire Validator — Pre-Restamp Contradictions, Producer Ownership, One Finalizer

- Implement one shared pure finalizer `finalizeWorkspaceCleanupScanResult(raw, { requestedIds, ownerHostId, expectedProducerHostId })` used by desktop IPC, runtime RPC, paired web `scanStream` (`kind === 'result'`), and paired web unary `workspaceCleanup.scan`:
  1. Progress frames (`kind === 'progress'`) and cached snapshot reads (`getCachedScan`) strip `absentTargets` and never authorize absence.
  2. Validate `raw.absentTargets` **before** owner re-stamping:
     - Must be an array with `length <= requestedIds.size` and `length <= WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT`, with zero duplicate `worktreeId`s; any oversized, non-array, malformed, or duplicate claim fails closed (discards all `absentTargets` from that leg).
     - Each entry must have a valid `worktreeId` (non-empty `repoId`, non-empty absolute `worktreePath`, present in `requestedIds` for that exact leg and chunk) and producer `executionHostId` matching `expectedProducerHostId` (preserving separation between serving-local rows and nested SSH rows).
     - Run contradiction checks against the **raw pre-restamped** `candidates` and `errors` for that producer host: reject if `worktreeId` is in `candidates` or `repoId` is in `errors`.
  3. After validation, re-stamp `candidates`, `errors`, and validated `absentTargets` with the single dispatch-captured canonical `ownerHostId`.
- Per-chunk isolation in `preflightWorkspaceCleanupCandidates`: chunk `targets` into `chunkTargets` (`<= WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT`) and evaluate each chunk against only that chunk's validated `provenAbsentIdentities` (never unioned across chunks).
- Fail-closed defaults: hostless target (`normalizeExecutionHostId(target.executionHostId) === null`) and omitted `provenAbsentIdentities` are never `alreadyGone`; STA-4343 host-identity mismatch guard stays `{ ok: false, failure }`.

### E6: Attempt-Fenced Queue Ownership with Per-Row Admission

- Add `queueOwnerId?: string` to `WorktreeDeleteState` (`worktree-delete-state-types.ts`).
- `markWorktreesQueuedForDeletion(worktrees, ownerId?)` returns a per-row admission result `ReadonlyMap<string, { admitted: boolean; writtenKey: string }>`:
  - Admits a row only if no active `'deleting'` state or other owner's `'queued'` state exists at either the computed key or its bare/qualified counterpart; otherwise returns `admitted: false` without mutating state.
- Add `clearQueuedWorktreeDeleteState(worktreeId, executionHostId, ownerId, writtenKey?)`:
  - Inspects literal `writtenKey`, literal host-qualified key, and literal bare key separately (closing bidirectional bare <-> qualified key drift).
  - Deletes a key **only** when `entry.isDeleting && entry.error === null && entry.phase === 'queued' && entry.queueOwnerId === ownerId`.
- Pass `queueOwnerId` and per-row admission (`admitted`, `writtenKey`) through:
  - Acquisition (`useWorkspaceCleanupRemoval`, `useWorkspaceCleanupUnverifiedRemoval`), dispatch (`removeWorkspaceCleanupCandidates`), promotion (`markWorktreesDeleting` clears `queueOwnerId`), provisional ancestor skip & redispatch (`createPostBatchLateSettlementReporter` preserves or reacquires admission before retrying), early refusal (`beginHostQualifiedRemoval` uses owner-checked clear when `queueOwnerId` is supplied), `onError` / cancel, and dialog unmount (store clear runs unconditionally regardless of `mountedRef.current`).
  - Obsolete attempts (`!browseAttempt.owns(identity)` or `!admitted`) never clear newer state.

### E9: Existing Owner-Scoped Catalog Refresh

- When `removeWorkspaceCleanupCandidates` settles one or more `alreadyGone` targets, trigger a best-effort, non-blocking `get().fetchWorktrees(repoId)` for each affected `repoId` (deduplicated by the existing worktree listing slice) so any stale sidebar catalog row reconciles through Orca's normal authoritative catalog pipeline.

### E10: Variant B Header Copy Across All 3 Consumers

- Add localized success keys `components.workspace.cleanup.done.allDeletedTitle` (`"Deleted {{count}} workspaces"`, `allDeletedTitle_one` / `defaultValue_one: "Deleted {{count}} workspace"`) in `src/renderer/src/i18n/locales/en.json` (and locale catalog fallback).
- Keep the `phase === 'finished'` check at the presentation boundary (`WorkspaceCleanupRunStep`, `WorkspaceCleanupRunCardContent`, `WorkspaceCleanupStatusChip` accessible label + tooltip).
- In `getWorkspaceCleanupRunFinishedTitle(t, { deleted, total, failed })`: use `allDeletedTitle` when `failed === 0 && deleted === total`, and existing `singleTitle` / `title` (`Deleted X of Y workspace(s)`) when `failed > 0`.
- Update existing `workspace-cleanup-run.test.tsx` assertions from `'Deleted 3 of 3 workspaces'` to `'Deleted 3 workspaces'` while retaining `'Deleted 2 of 3 workspaces'` for partial failures.

## Performance

- **I/O & IPC**: One routed strict git read per targeted repo (shared via `readSharedRawWorktreeGraph`), plus one `lstat` only for targets absent from the git graph. Zero new IPC channels. Scan-owner snapshot reconciliation skips disk writes when the cached snapshot does not contain the absent row or is newer.
- **CPU & memory**: Wire validation and publication-token checks are O(N) per chunk (`<= 500`), O(1) per lookup.
- **Subscriptions & UI**: Zero new store subscriptions, timers, or listeners.

## Required D4 Test Matrix (Fail-First)

1. **Git authority**:
   - Strict listing failure (non-zero exit, corrupt `.git`, `EACCES`, timeout, abort) and `ENOENT` on `repo.path` -> NOT `alreadyGone`.
   - Unfiltered strict graph retains create-preparation registrations and prunable git-registered worktrees -> stay present, NOT `alreadyGone`.
   - Unregistered directory still present on disk (`lstat` succeeds) or `lstat` returns `EACCES` -> NOT `alreadyGone`; `lstat` returning `ENOENT` with verified repo continuity -> `alreadyGone`.
   - Replacement repo at `repo.path`, folder-upgrade rewritten path, Windows/WSL alias, relative/malformed `"repoId::"` ID, folder repo child, disconnected SSH with no metadata -> fail closed.
   - Single routed read used (no strict + lenient double read).
2. **Wire & host isolation**:
   - Shared finalizer across desktop IPC, runtime RPC, paired web stream + unary fallback: pre-restamp contradiction checks, serving-local vs nested-SSH producer separation, duplicate/oversized/malformed/out-of-request rejection, transport-captured canonical host ID.
   - Progress frames and cached snapshots never authorize absence.
   - Old peer omitting `absentTargets`, `method_not_found`, paused/unreachable host, hidden repo, multi-chunk where chunk 2 fails -> NOT `alreadyGone`.
   - Hostless target, omitted coverage, STA-4343 mismatch guard -> fail closed.
3. **Races & publication ordering**:
   - Older in-flight broad scan & its progress frames cannot resurrect a pruned row; newer broad scan (`scanToken > observedScanToken`) is not cancelled and publishes a recreated workspace.
   - Late `alreadyGone` settlement after a newer scan already published does not prune the recreated row or shared marks.
   - Same-ID twins: A gone + B alive; both in one batch; pending/failed live twin stays survivor; 3rd host not masked; uncovered host (`hasUncoveredHosts: true`) preserves shared marks and surfaces; normal `worktreeIds.length === 0` remote leg does NOT set `hasUncoveredHosts`.
4. **Persistence, queue lifecycle & catalog refresh**:
   - Scan-owner cache reconciliation removes matching stale entry, skips rewrite when absent from snapshot or snapshot is newer, works on desktop & remote/paired-web without new IPC.
   - Queue admission (`admitted: true/false`), bidirectional bare <-> qualified key drift, `queueOwnerId` isolation against sidebar `'deleting'`, error states, `Delete anyway` retries, early refusal, provisional ancestor skip & late redispatch, and dialog unmount.
   - `fetchWorktrees(repoId)` triggered for affected repo after `alreadyGone` settlement.
5. **Run outcome & UX**:
   - Variant B header copy (`Deleted 1 workspace`, `Deleted 4 workspaces`, `Deleted 3 of 4 workspaces`) across `WorkspaceCleanupRunStep`, `WorkspaceCleanupRunCardContent`, and `WorkspaceCleanupStatusChip` (accessible label + tooltip), red banner only when `failed > 0`, no error toast, no new success toast.
   - Gone child with live parent (parent proceeds); failed child with gone parent (ancestor skip holds).
   - Built fixtures in light, dark, and 360px narrow across empty, 1, 4, and 20+ (scrolling) rows, verifying mouse/keyboard reachability and 16px inner edges.
