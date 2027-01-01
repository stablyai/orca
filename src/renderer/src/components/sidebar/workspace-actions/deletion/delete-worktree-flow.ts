import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store/index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  getSelectedWorktreeFromState,
  getWorktreeOnHostFromState
} from '@/store/workspaces/selection/worktree-on-host-selector'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import {
  showNoDeletableWorkspacesToast,
  showWorkspaceListChangedToast
} from '../../worktree-list/listing/stale-workspace-list-toast'
import { getWorkspaceDeleteLineage } from './workspace-delete-lineage'
import {
  resolveSshWorkspaceForget,
  type SshWorkspaceForgetResolution
} from './ssh-workspace-forget-resolution'
import { resolveWorktreeOperationRouteResultForHost } from '@/lib/workspace/ownership/worktree-operation-route'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  isConfirmedWorktree,
  resolveWorktreeBatchDeleteTargets,
  toWorktreeDeleteIdentities,
  withShownCheckout,
  type WorktreeBatchDeleteOptions,
  type WorktreeDeleteIdentity,
  type WorktreeDeleteOptions
} from './worktree-delete-request'
import { runWorktreeDeletesInParallel } from './worktree-delete-execution'
import {
  openWslOfflineWorkspaceForget,
  wslOfflineWorkspaceDistro
} from './wsl-offline-workspace-forget'
import { collectRemovalUnsavedFiles } from '@/lib/editor/unsaved-files/removal-unsaved-editor-files'
import { runUnlessUnsavedInOtherWindow } from './other-window-unsaved-files'

function resolveHostForgetRoute(
  state: ReturnType<typeof useAppStore.getState>,
  target: NonNullable<ReturnType<typeof getWorktreeOnHostFromState>>,
  repo: Repo | null | undefined
): { ambiguous: boolean; sshResolution: SshWorkspaceForgetResolution } {
  if (isPairedWebClientWindow()) {
    return { ambiguous: false, sshResolution: { kind: 'not-ssh' } }
  }
  const routeResult = resolveWorktreeOperationRouteResultForHost(
    state,
    target.id,
    getWorktreeExecutionHostId(target, repo ?? undefined)
  )
  if (routeResult.kind === 'ambiguous') {
    return { ambiguous: true, sshResolution: { kind: 'not-ssh' } }
  }
  return {
    ambiguous: false,
    sshResolution: resolveSshWorkspaceForget({
      route: routeResult.kind === 'resolved' ? routeResult.route : null,
      sshTargetLabels: state.sshTargetLabels
    })
  }
}

function openOrphanedProjectWorkspaceForget(
  state: ReturnType<typeof useAppStore.getState>,
  target: NonNullable<ReturnType<typeof getWorktreeOnHostFromState>>,
  onDeleted?: WorktreeBatchDeleteOptions['onDeleted']
): void {
  state.openModal('forget-ssh-workspace', {
    worktreeId: target.id,
    worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
    displayName: target.displayName,
    resolution: { kind: 'orphaned-project', executionHostId: target.hostId ?? null },
    ...(onDeleted ? { onDeleted } : {})
  })
}

function refuseMissingWorktree(worktreeId: string): void {
  // Folder callers own another deletion route; missing Git records cannot establish that those workspaces vanished.
  if (parseWorkspaceKey(worktreeId)?.type !== 'folder') {
    showWorkspaceListChangedToast()
  }
}

/** Deletes the workspace a selection names, pinned to the host of its own row. */
export function runSelectedWorktreeDelete(
  worktreeId: string,
  selectedHostId: ExecutionHostId
): void {
  const target = getSelectedWorktreeFromState(useAppStore.getState(), worktreeId, selectedHostId)
  if (!target) {
    refuseMissingWorktree(worktreeId)
    return
  }
  runWorktreeDelete(worktreeId, {
    expectedHostId: target.hostId ?? selectedHostId,
    // The selection names the server, so the row may not be the copy that was selected.
    forceConfirm: target.hostId !== undefined && target.hostId !== selectedHostId
  })
}

/** Standard Git-worktree deletion funnel; stale record/instance guards precede confirmation preferences. */
export function runWorktreeDelete(worktreeId: string, options: WorktreeDeleteOptions = {}): void {
  const state = useAppStore.getState()
  // Qualify row actions by host; an unqualified id shared by two hosts resolves to nothing, never the first copy.
  const row = getWorktreeOnHostFromState(state, worktreeId, options.expectedHostId) ?? null
  const { expectedIdentity } = options
  if (!row || (expectedIdentity && !isConfirmedWorktree(row, expectedIdentity))) {
    refuseMissingWorktree(worktreeId)
    return
  }
  const target = withShownCheckout(row, expectedIdentity)
  if (target.isMainWorktree) {
    const repo = findRepoForHost(state.repos, target.repoId, {
      hostId: target.hostId,
      settings: state.settings
    })
    if (
      !repo &&
      !isPairedWebClientWindow() &&
      !state.repos.some((entry) => entry.id === target.repoId)
    ) {
      const { ambiguous, sshResolution } = resolveHostForgetRoute(state, target, undefined)
      if (!ambiguous) {
        if (sshResolution.kind !== 'not-ssh') {
          state.openModal('forget-ssh-workspace', {
            worktreeId: target.id,
            worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
            displayName: target.displayName,
            resolution: sshResolution
          })
          return
        }
        openOrphanedProjectWorkspaceForget(state, target)
        return
      }
    }
    // Git cannot remove primary checkouts; offer project removal while retaining files on disk.
    state.openModal('confirm-remove-folder', {
      repoId: target.repoId,
      displayName: repo?.displayName ?? target.displayName,
      hostId: getWorktreeExecutionHostId(target, repo ?? undefined)
    })
    return
  }
  if (target.hostId) {
    state.clearWorktreeDeleteState(worktreeId, target.hostId)
  } else {
    state.clearWorktreeDeleteState(worktreeId)
  }

  // This app's own SSH rows can only be forgotten; paired clients lack desktop SSH metadata, so their RPC must handle deletion instead.
  const matchingRepos = state.repos.filter((entry) => entry.id === target.repoId)
  const repo = target.hostId
    ? findRepoForHost(matchingRepos, target.repoId, { hostId: target.hostId })
    : matchingRepos.length === 1
      ? matchingRepos[0]
      : null
  // An offline workspace's files can't be reached from Windows; Orca can only forget it.
  const offlineDistro = isPairedWebClientWindow() ? null : wslOfflineWorkspaceDistro(state, target)
  if (offlineDistro) {
    openWslOfflineWorkspaceForget(state, target, offlineDistro)
    return
  }
  const { ambiguous: routeAmbiguous, sshResolution } = resolveHostForgetRoute(state, target, repo)
  if (sshResolution.kind !== 'not-ssh') {
    // Metadata-only forgetting cannot fail on registered lineage children, so skip their removal warning.
    state.openModal('forget-ssh-workspace', {
      worktreeId,
      // Why (STA-11912): a same-id replacement must not inherit this confirmation.
      worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
      displayName: target.displayName,
      resolution: sshResolution
    })
    return
  }
  if (!repo && matchingRepos.length === 0 && !routeAmbiguous && !isPairedWebClientWindow()) {
    openOrphanedProjectWorkspaceForget(state, target)
    return
  }

  const deleteLineage = getWorkspaceDeleteLineage(
    target,
    getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    state.worktreeLineageById
  )
  const hasLineageChildren = deleteLineage.descendants.length > 0
  // Skip-confirm preferences never authorize discarding unsaved editor text.
  const skipConfirm =
    !options.forceConfirm &&
    !target.taskFolderRoot &&
    (state.settings?.skipDeleteWorktreeConfirm ?? false) &&
    collectRemovalUnsavedFiles(useAppStore.getState, [target]).length === 0
  if (skipConfirm && !hasLineageChildren) {
    runUnlessUnsavedInOtherWindow(
      [target],
      () => void runWorktreeDeletesInParallel([target]),
      () => runWorktreeBatchDelete(toWorktreeDeleteIdentities([target]), { forceConfirm: true })
    )
    return
  }
  state.openModal('delete-worktree', {
    worktreeId,
    worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
    ...(hasLineageChildren
      ? {
          lineageDeleteIdentities: toWorktreeDeleteIdentities(deleteLineage.deleteAllTargets),
          lineagePreserveIdentities: toWorktreeDeleteIdentities([
            target,
            ...deleteLineage.descendants
          ])
        }
      : {}),
    ...(options.forceConfirm || hasLineageChildren ? { allowSkipConfirm: false } : {})
  })
}

export function runWorktreeBatchDelete(
  requestedWorktrees: readonly string[] | readonly WorktreeDeleteIdentity[],
  options: WorktreeBatchDeleteOptions = {}
): boolean {
  const state = useAppStore.getState()
  const targets = resolveWorktreeBatchDeleteTargets(requestedWorktrees, (worktreeId, hostId) =>
    getWorktreeOnHostFromState(state, worktreeId, hostId)
  )
  if (!targets) {
    showWorkspaceListChangedToast()
    return false
  }

  if (targets.length === 0) {
    showNoDeletableWorkspacesToast()
    return false
  }

  for (const target of targets) {
    if (target.hostId) {
      state.clearWorktreeDeleteState(target.id, target.hostId)
    } else {
      state.clearWorktreeDeleteState(target.id)
    }
  }

  if (targets.length === 1 && !isPairedWebClientWindow()) {
    const offlineDistro = wslOfflineWorkspaceDistro(state, targets[0])
    if (offlineDistro) {
      openWslOfflineWorkspaceForget(state, targets[0], offlineDistro)
      return true
    }
    if (!state.repos.some((entry) => entry.id === targets[0].repoId)) {
      const { ambiguous, sshResolution } = resolveHostForgetRoute(state, targets[0], undefined)
      if (!ambiguous && sshResolution.kind === 'not-ssh') {
        openOrphanedProjectWorkspaceForget(state, targets[0], options.onDeleted)
        return true
      }
    }
  }

  // Bulk removal can destroy multiple directories; retain explicit confirmation.
  const singleTargetLineage =
    targets.length === 1
      ? getWorkspaceDeleteLineage(
          targets[0],
          getIndexedAllWorktrees(selectWorktreesByRepo(state)),
          state.worktreeLineageById
        )
      : null
  const singleTargetHasLineageChildren = (singleTargetLineage?.descendants.length ?? 0) > 0
  const skipConfirm =
    !options.forceConfirm &&
    targets.length === 1 &&
    !targets[0].taskFolderRoot &&
    !singleTargetHasLineageChildren &&
    (state.settings?.skipDeleteWorktreeConfirm ?? false) &&
    collectRemovalUnsavedFiles(useAppStore.getState, targets).length === 0
  if (skipConfirm) {
    const deleteNow = (): void =>
      void runWorktreeDeletesInParallel(targets, {
        onForceDeleted: (deletedTarget) => options.onDeleted?.([deletedTarget])
      }).then((deletedTargets) => {
        if (deletedTargets.length > 0) {
          options.onDeleted?.(deletedTargets)
        }
      })
    runUnlessUnsavedInOtherWindow(targets, deleteNow, () =>
      runWorktreeBatchDelete(requestedWorktrees, { ...options, forceConfirm: true })
    )
    return true
  }

  if (targets.length === 1) {
    state.openModal('delete-worktree', {
      worktreeId: targets[0].id,
      worktreeDeleteIdentities: toWorktreeDeleteIdentities(targets),
      ...(singleTargetHasLineageChildren && singleTargetLineage
        ? {
            lineageDeleteIdentities: toWorktreeDeleteIdentities(
              singleTargetLineage.deleteAllTargets
            ),
            lineagePreserveIdentities: toWorktreeDeleteIdentities([
              targets[0],
              ...singleTargetLineage.descendants
            ])
          }
        : {}),
      ...(options.forceConfirm || singleTargetHasLineageChildren
        ? { allowSkipConfirm: false }
        : {}),
      ...(options.onDeleted ? { onDeleted: options.onDeleted } : {}),
      ...(options.forceOnConfirm === false ? { forceOnConfirm: false } : {})
    })
    return true
  }

  state.openModal('delete-worktree', {
    worktreeIds: targets.map((target) => target.id),
    worktreeDeleteIdentities: toWorktreeDeleteIdentities(targets),
    allowSkipConfirm: false,
    ...(options.onDeleted ? { onDeleted: options.onDeleted } : {}),
    ...(options.forceOnConfirm === false ? { forceOnConfirm: false } : {})
  })
  return true
}
