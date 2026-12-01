# Design: Treat Already-Gone Workspaces as Deleted in Workspace Cleanup

## Problem and Root Cause

In the Workspace Cleanup dialog (`WorkspaceCleanupDialog`), a user can select one or more workspaces from the browse list (`workspaceCleanupScan.candidates`) and delete them. The results view (`WorkspaceCleanupRunStep`) displays each row's outcome.

When a workspace disappears on its host _after_ the browse scan and _before_ delete preflight runs (for example, removed externally, by automatic cleanup, or from another window):

1. `useWorkspaceCleanupRemoval` (or `useWorkspaceCleanupUnverifiedRemoval`) marks the targeted rows as `phase: 'queued'` in `deleteStateByWorktreeId`, starts a run in `useWorkspaceCleanupRunStore`, and calls `startWorkspaceCleanupBackgroundRemoval` -> `removeWorkspaceCleanupCandidates`.
2. `preflightWorkspaceCleanupCandidates` (`src/renderer/src/store/slices/workspace-cleanup/workspace-cleanup-removal-targets.ts`) rescans the targeted `worktreeIds` via `scanWorkspaceCleanupHosts`.
3. Because the workspace no longer exists, the host scan returns `candidates: []` and `errors: []` for it.
4. `evaluateWorkspaceCleanupPreflight` (`workspace-cleanup-removal-targets.ts:253-255`) hits `if (!candidate)` and returns `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }` (`"Workspace no longer exists."`).
5. `removeWorkspaceCleanupCandidates` (`workspace-cleanup-removal.ts:93-95`) appends that failure to `failures` instead of `removedIds` / `removedIdentities`:
   - `workspaceCleanupScan.candidates` is not pruned, so the stale row remains in the browse list.
   - `WorkspaceCleanupRunStep` (`workspace-cleanup-run-step.tsx`) renders the row as `status: 'failed'` (`"Couldn't delete"` and `"Workspace no longer exists."` in red) and decrements the deleted count.
   - `WorkspaceCleanupRunCard` shows `"N couldn't be deleted."` in red.
   - `showWorkspaceCleanupRemovalResultToasts` shows an error toast (`"Workspaces not removed: N"`, `"Workspace no longer exists."`).
   - `startWorkspaceCleanupBackgroundRemoval` pushes the row into `failedCandidates`, which can falsely block deleting a parent workspace in the same batch.

## Approved Behavior

- When delete preflight confirms a workspace no longer exists on its host, the delete completes cleanly as deleted:
  - The row stays in `WorkspaceCleanupRunStep` with `status: 'deleted'` (green check, `"Deleted"`, no failure second line), so batch counts (`Deleted 1 workspace` / `Deleted X of Y workspaces`) add up.
  - The row is pruned from `workspaceCleanupScan.candidates`, `workspaceCleanupDismissals`, `workspaceCleanupViewedCandidates`, and persisted dismissals (preserving same-ID survivors on other hosts).
  - No error toast is shown for it, and no new success toast is added.
  - No pre-delete state is added to `CandidateRow` (gone workspaces are not in the browse scan).
- Real failures (workspace still exists and `removeWorktree` fails, repo scan error, git-status error, risk escalation, live agent started, disconnected/unreachable host, host-identity mismatch) keep their exact current behavior and copy.

## Smallest Coherent Change

### 1. Track clean host scans in `scanWorkspaceCleanupHosts` / `preflightWorkspaceCleanupCandidates`

In `workspace-cleanup-host-scan.ts` (or via a small metadata field on `WorkspaceCleanupScanResult` / internal preflight helper), record which `ExecutionHostId`s actually completed a scan without `method_not_found`, abort, or missing environment:

- Local IPC scan (`window.api.workspaceCleanup.scan`): `'local'` (or the paired web client's host ID).
- Each remote runtime host whose `workspaceCleanup.scan` RPC resolved cleanly: `host.hostId`.
- If a remote runtime host is unreachable, `scanRemoteHost` already synthesizes `'ssh-disconnected'` candidates so `resolved.candidate` is defined (and fails `!canQueueWorkspaceCleanupCandidate`).
- If an SSH repo is disconnected, desktop main's `scanRepoWorkspaces` already synthesizes `'ssh-disconnected'` candidates.
- Explicitly tracking `scannedHostIds` closes the remaining gap where a remote runtime host returned `method_not_found` (older host) or disappeared from `state.runtimeEnvironments`: we only treat `!candidate` as already gone when the target's confirmed host actually completed a scan cleanly (or for legacy hostless targets, when local scan succeeded).

### 2. Distinguish `alreadyGone` in `evaluateWorkspaceCleanupPreflight`

In `src/renderer/src/store/slices/workspace-cleanup/workspace-cleanup-removal-targets.ts`:

- Extend `WorkspaceCleanupPreflightResult`:
  ```ts
  export type WorkspaceCleanupPreflightResult =
    | {
        ok: true
        alreadyGone?: false
        target: WorkspaceCleanupRemovalTarget
        candidate: WorkspaceCleanupCandidate
        sameIdSurvivingHostId?: ExecutionHostId
      }
    | {
        ok: true
        alreadyGone: true
        target: WorkspaceCleanupRemovalTarget
        identity: string
      }
    | { ok: false; failure: WorkspaceCleanupFailure }
  ```
- At `if (!candidate)` (line 253):
  - When `repoScanFailure` is `null` and the target's host is confirmed scanned cleanly (i.e. `!target.executionHostId` or `scannedHostIds` includes `target.executionHostId`, or `scannedHostIds` is omitted in direct unit calls where the caller supplies a clean scan):
    - Return `{ ok: true, alreadyGone: true, target, identity }` where `identity = target.executionHostId ? getWorkspaceCleanupHostIdentity(target.executionHostId, target.worktreeId) : getWorkspaceCleanupCandidateIdentity({ worktreeId: target.worktreeId })`.
  - Otherwise (unscanned remote host), keep returning `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }`.
- Keep the host-identity mismatch guard at line 277 (`target.approvedCandidate && candidateIdentity !== getWorkspaceCleanupCandidateIdentity(target.approvedCandidate)`) returning `{ ok: false, failure: getWorkspaceCleanupMissingFailure(target) }`. That guard enforces STA-4343 host isolation and is not a missing-workspace case.

### 3. Prune and clear queued delete state in `removeWorkspaceCleanupCandidates`

In `src/renderer/src/store/slices/workspace-cleanup/workspace-cleanup-removal.ts`:

- When `preflight.ok && preflight.alreadyGone`:
  - Push `preflight.target.worktreeId` to `removedIds` and add `preflight.identity` to `removedIdentities`.
  - Do **not** push to `targetsToRemove` (skip `get().removeWorktree(...)`, since nothing remains on disk).
  - Clear any queued `deleteStateByWorktreeId` entry that the caller set before dispatch: if `deleteState?.isDeleting && deleteState.error === null && deleteState.phase === 'queued'`, call `get().clearWorktreeDeleteState(preflight.target.worktreeId, preflight.target.executionHostId ?? undefined)`. This prevents a leaked `queued` overlay without clobbering an active sidebar deletion (`phase: 'deleting'`) or an error state.
- The existing `if (removedIds.length > 0)` pruning block (lines 170-209) then runs unchanged:
  - Invalidates scan progress.
  - Filters `removedIdentities` out of `state.workspaceCleanupScan.candidates`.
  - Prunes `workspaceCleanupDismissals` and `workspaceCleanupViewedCandidates` for `prunableWorktreeIds` (preserving same-ID survivors on other hosts).
  - Calls `window.api.workspaceCleanup.dismiss({ dismissals: [], removedWorktreeIds })`.

### 4. Downstream UI, Run Store, and Toasts

No behavioral or copy changes are required in `WorkspaceCleanupRunStep`, `WorkspaceCleanupRunStore`, `WorkspaceCleanupRunCard`, `CandidateRow`, or `workspace-cleanup-removal-toasts.ts`:

- `startWorkspaceCleanupBackgroundRemoval` sees `result.failures.length === 0` and calls `onRowRemoved(candidate)`, which marks the row `'deleted'` in `useWorkspaceCleanupRunStore`.
- `WorkspaceCleanupRunStep` renders the row with green `✓ Deleted`, no red text, and no failure second line, and includes it in the deleted count in the header.
- `showWorkspaceCleanupRemovalResultToasts` sees no failure for the row and emits no error toast.
- `onDeselect(settlement.removedIdentities)` clears it from `selectedIds`.

## Alternatives Considered

1. **Special-case `"Workspace no longer exists."` in `WorkspaceCleanupRunStep` and `workspace-cleanup-removal-toasts.ts`**: Rejected. Couples UI to localized error copy, leaves the stale candidate in `workspaceCleanupScan.candidates` and persisted dismissals, leaks `deleteStateByWorktreeId`, and still marks the row failed for ancestor-skip checks.
2. **Skip preflight missingness and map `removeWorktree` `ENOENT` errors to success**: Rejected. Preflight runs before `removeWorktree`, so `removeWorktree` is never reached; bypassing preflight would weaken STA-4343 host-ownership and risk-escalation checks.
3. **Add a separate `'already-removed'` status to `WorkspaceCleanupRunRowStatus`**: Rejected. Unnecessary state-machine expansion; the approved behavior renders the row identically to `'deleted'` and counts it in the deleted total.

## What Evidence Would Disprove This Design

- **False positive on unreachable/unscanned remote host**: If a disconnected SSH host or unreachable/older remote runtime host yields `resolved.candidate === undefined` with `scanErrors === []` and passes the `scannedHostIds` check, a still-existing remote workspace would be falsely reported as deleted and pruned from the list.
- **Same-ID cross-host collision**: If Host A's workspace is gone while Host B has a workspace with the same `worktreeId`, pruning must remove only Host A's host-qualified identity from `workspaceCleanupScan.candidates` and must retain Host B's candidate, dismissal, and viewed marks.
- **Leaked queued delete state**: If `deleteStateByWorktreeId` still holds `phase: 'queued'` after an `alreadyGone` preflight, the sidebar/dialog would treat the worktree ID as stuck deleting.
- **TOCTOU window after preflight**: If a workspace disappears _between_ preflight and `removeWorktree`, preflight will have seen it and `removeWorktree` will run; if real usage frequently hits that narrower window with a missing-workspace error, `removeWorktree` error handling would need a follow-up.

## Performance

- **I/O & IPC**: Strictly reduces work for already-gone workspaces by skipping `removeWorktree` IPC/git teardown and error-toast rendering. No new IPC or RPC calls are introduced.
- **CPU & allocations**: `scannedHostIds` is a small `Set` (one entry per connected host, typically 1-5) checked in O(1) per target during the existing preflight loop (already bounded by `WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT = 500`).
- **Subscriptions & UI events**: Zero new store subscriptions, timers, or event listeners.

## Verification Plan

1. **Fail-first unit tests** (`src/renderer/src/store/slices/workspace-cleanup/`):
   - Gone workspace on clean preflight scan -> `alreadyGone: true`, `removedIds`/`removedIdentities` contain it, `failures: []`, `removeWorktree` not called, `workspaceCleanupScan.candidates` pruned, queued `deleteStateByWorktreeId` cleared.
   - Same-ID cross-host twin (Host A gone, Host B alive) -> only Host A pruned; Host B candidate, dismissal, and viewed state preserved.
   - Unscanned remote runtime host or repo scan error -> still returns `{ ok: false, failure }` (never `alreadyGone`).
   - Real delete failure (workspace exists, `removeWorktree` returns `{ ok: false, error }`) -> still returns `{ ok: false, failure }` unchanged.
2. **UI & fixture verification** (after implementation go-ahead):
   - Render `WorkspaceCleanupRunStep` fixture in light and dark themes across empty, 1 row, 4 rows, 20+ rows, and 360px narrow widths; verify scrolling, mouse/keyboard reachability, alignment, and non-clipping.
