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
import { resolveSshWorkspaceForget } from './ssh-workspace-forget-resolution'
import { resolveWorktreeOperationRouteForHost } from '@/lib/workspace/ownership/worktree-operation-route'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { hasStrongOrcaMetadata } from '../../../../../../shared/worktree/visibility/ownership'
import {
  isConfirmedWorktree,
  resolveWorktreeBatchDeleteTargets,
  toWorktreeDeleteIdentities,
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

function refuseMissingWorktree(worktreeId: string): void {
  // Folder callers own another deletion route; missing Git records cannot establish that those workspaces vanished.
  if (parseWorkspaceKey(worktreeId)?.type !== 'folder') {
    showWorkspaceListChangedToast()
  }
}

type ResolvedTargetRepo = {
  repo: Repo | null
  isMissingRepo: boolean
}

type WorktreeConfirmationTarget = Pick<
  Worktree,
  | 'isMainWorktree'
  | 'taskFolderRoot'
  | 'createdAt'
  | 'createdWithAgent'
  | 'pushTarget'
  | 'sparseBaseRef'
  | 'sparsePresetId'
>

function resolveTargetRepo(
  state: Pick<ReturnType<typeof useAppStore.getState>, 'repos' | 'settings'>,
  target: Pick<Worktree, 'repoId' | 'hostId'>
): ResolvedTargetRepo {
  const matchingRepos = state.repos.filter((entry) => entry.id === target.repoId)
  if (target.hostId) {
    const repo =
      findRepoForHost(matchingRepos, target.repoId, {
        hostId: target.hostId,
        settings: state.settings
      }) ?? null
    return { repo, isMissingRepo: repo === null }
  }
  if (matchingRepos.length === 0) {
    return { repo: null, isMissingRepo: true }
  }
  if (matchingRepos.length === 1) {
    return { repo: matchingRepos[0], isMissingRepo: false }
  }
  return { repo: null, isMissingRepo: false }
}

/** Confirm-only safety gate: unprovenanced or unresolved linked Git worktrees never skip confirmation. */
export function isUnprovenancedLinkedGitWorktree(
  target: WorktreeConfirmationTarget,
  repo: Pick<Repo, 'kind'> | null | undefined
): boolean {
  return (
    (repo == null || isGitRepoKind(repo)) &&
    !target.isMainWorktree &&
    !target.taskFolderRoot &&
    !hasStrongOrcaMetadata(target)
  )
}

export function resolveWorktreeDeleteConfirmation(args: {
  target: WorktreeConfirmationTarget
  repo: Pick<Repo, 'kind'> | null | undefined
  forceConfirm?: boolean
  hasLineageChildren: boolean
  skipDeleteWorktreeConfirm: boolean
  hasUnsavedFiles: boolean
}): { skipConfirm: boolean; allowSkipConfirm: boolean } {
  const unprovenanced = isUnprovenancedLinkedGitWorktree(args.target, args.repo)
  const allowSkipConfirm = !args.forceConfirm && !args.hasLineageChildren && !unprovenanced
  const skipConfirm =
    allowSkipConfirm &&
    !args.target.taskFolderRoot &&
    args.skipDeleteWorktreeConfirm &&
    !args.hasUnsavedFiles
  return { skipConfirm, allowSkipConfirm }
}

function clearTargetDeleteState(
  state: ReturnType<typeof useAppStore.getState>,
  target: Pick<Worktree, 'id' | 'hostId'>
): void {
  if (target.hostId) {
    state.clearWorktreeDeleteState(target.id, target.hostId)
  } else {
    state.clearWorktreeDeleteState(target.id)
  }
}

function openDesktopForgetModal(
  state: ReturnType<typeof useAppStore.getState>,
  target: Worktree,
  resolvedRepo: ResolvedTargetRepo
): boolean {
  if (isPairedWebClientWindow()) {
    return false
  }
  // An offline workspace's files can't be reached from Windows; Orca can only forget it.
  const offlineDistro = wslOfflineWorkspaceDistro(state, target)
  if (offlineDistro) {
    openWslOfflineWorkspaceForget(state, target, offlineDistro)
    return true
  }
  // This app's own SSH rows can only be forgotten; paired clients lack desktop SSH metadata.
  const sshResolution = resolveSshWorkspaceForget({
    route: resolveWorktreeOperationRouteForHost(
      state,
      target.id,
      getWorktreeExecutionHostId(target, resolvedRepo.repo ?? undefined)
    ),
    sshTargetLabels: state.sshTargetLabels
  })
  if (sshResolution.kind !== 'not-ssh') {
    // Metadata-only forgetting cannot fail on registered lineage children, so skip their removal warning.
    state.openModal('forget-ssh-workspace', {
      worktreeId: target.id,
      // Why (STA-11912): a same-id replacement must not inherit this confirmation.
      worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
      displayName: target.displayName,
      resolution: sshResolution
    })
    return true
  }
  if (!resolvedRepo.isMissingRepo) {
    return false
  }
  state.openModal('forget-ssh-workspace', {
    worktreeId: target.id,
    worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
    displayName: target.displayName,
    resolution: {
      kind: 'missing-project',
      executionHostId: target.hostId ?? LOCAL_EXECUTION_HOST_ID
    }
  })
  return true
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
  const target = getWorktreeOnHostFromState(state, worktreeId, options.expectedHostId) ?? null
  const { expectedIdentity } = options
  if (!target || (expectedIdentity && !isConfirmedWorktree(target, expectedIdentity))) {
    refuseMissingWorktree(worktreeId)
    return
  }
  const resolvedRepo = resolveTargetRepo(state, target)
  const { repo, isMissingRepo } = resolvedRepo
  if (target.isMainWorktree && (!isMissingRepo || isPairedWebClientWindow())) {
    // Git cannot remove primary checkouts; offer project removal while retaining files on disk.
    state.openModal('confirm-remove-folder', {
      repoId: target.repoId,
      displayName: repo?.displayName ?? target.displayName,
      hostId: getWorktreeExecutionHostId(target, repo ?? undefined)
    })
    return
  }
  clearTargetDeleteState(state, target)

  if (openDesktopForgetModal(state, target, resolvedRepo)) {
    return
  }

  const deleteLineage = getWorkspaceDeleteLineage(
    target,
    getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    state.worktreeLineageById
  )
  const hasLineageChildren = deleteLineage.descendants.length > 0
  // Skip-confirm never authorizes discarding unsaved text or unprovenanced Git checkouts.
  const confirmation = resolveWorktreeDeleteConfirmation({
    target,
    repo,
    forceConfirm: options.forceConfirm,
    hasLineageChildren,
    skipDeleteWorktreeConfirm: state.settings?.skipDeleteWorktreeConfirm ?? false,
    hasUnsavedFiles: collectRemovalUnsavedFiles(useAppStore.getState, [target]).length > 0
  })
  if (confirmation.skipConfirm) {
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
    ...(!confirmation.allowSkipConfirm ? { allowSkipConfirm: false } : {})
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
    clearTargetDeleteState(state, target)
  }

  const singleTargetRepo = targets.length === 1 ? resolveTargetRepo(state, targets[0]) : null
  if (singleTargetRepo && openDesktopForgetModal(state, targets[0], singleTargetRepo)) {
    return true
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
  const singleTargetConfirmation =
    targets.length === 1
      ? resolveWorktreeDeleteConfirmation({
          target: targets[0],
          repo: singleTargetRepo?.repo,
          forceConfirm: options.forceConfirm,
          hasLineageChildren: singleTargetHasLineageChildren,
          skipDeleteWorktreeConfirm: state.settings?.skipDeleteWorktreeConfirm ?? false,
          hasUnsavedFiles: collectRemovalUnsavedFiles(useAppStore.getState, targets).length > 0
        })
      : null
  if (singleTargetConfirmation?.skipConfirm) {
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
      ...(!singleTargetConfirmation?.allowSkipConfirm ? { allowSkipConfirm: false } : {}),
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
