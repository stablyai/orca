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
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { hasStrongOrcaMetadata } from '#shared/worktree/visibility/ownership'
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
  repos: readonly Repo[],
  target: Pick<Worktree, 'repoId' | 'hostId'>
): ResolvedTargetRepo {
  const matchingRepos = repos.filter((entry) => entry.id === target.repoId)
  if (matchingRepos.length === 0) {
    return { repo: null, isMissingRepo: true }
  }
  const repo = target.hostId
    ? (findRepoForHost(matchingRepos, target.repoId, { hostId: target.hostId }) ?? null)
    : matchingRepos.length === 1
      ? matchingRepos[0]
      : null
  return { repo, isMissingRepo: false }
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
}): { skipConfirm: boolean; allowSkipConfirm: boolean } {
  const unprovenanced = isUnprovenancedLinkedGitWorktree(args.target, args.repo)
  const allowSkipConfirm = !args.forceConfirm && !args.hasLineageChildren && !unprovenanced
  const skipConfirm =
    allowSkipConfirm && !args.target.taskFolderRoot && args.skipDeleteWorktreeConfirm
  return { skipConfirm, allowSkipConfirm }
}

/** Only rows restored for another Orca server outlive their project; this app can just forget them. */
export function getMissingProjectHostId(
  target: Pick<Worktree, 'hostId' | 'isMainWorktree'>
): ExecutionHostId | null {
  const host = parseExecutionHostId(target.hostId)
  return host?.kind === 'runtime' && !target.isMainWorktree && !isPairedWebClientWindow()
    ? host.id
    : null
}

function openMissingProjectForget(target: Worktree, executionHostId: ExecutionHostId): void {
  useAppStore.getState().openModal('forget-ssh-workspace', {
    worktreeId: target.id,
    worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
    displayName: target.displayName,
    resolution: { kind: 'missing-project', executionHostId }
  })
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
  if (target.isMainWorktree) {
    const repo = findRepoForHost(state.repos, target.repoId, {
      hostId: target.hostId,
      settings: state.settings
    })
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
  const { repo, isMissingRepo } = resolveTargetRepo(state.repos, target)
  // An offline workspace's files can't be reached from Windows; Orca can only forget it.
  const offlineDistro = isPairedWebClientWindow() ? null : wslOfflineWorkspaceDistro(state, target)
  if (offlineDistro) {
    openWslOfflineWorkspaceForget(state, target, offlineDistro)
    return
  }
  const sshResolution = isPairedWebClientWindow()
    ? { kind: 'not-ssh' as const }
    : resolveSshWorkspaceForget({
        route: resolveWorktreeOperationRouteForHost(
          state,
          worktreeId,
          getWorktreeExecutionHostId(target, repo ?? undefined)
        ),
        sshTargetLabels: state.sshTargetLabels
      })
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
  const missingProjectHostId = isMissingRepo ? getMissingProjectHostId(target) : null
  if (missingProjectHostId) {
    openMissingProjectForget(target, missingProjectHostId)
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
    skipDeleteWorktreeConfirm: state.settings?.skipDeleteWorktreeConfirm ?? false
  })
  if (
    confirmation.skipConfirm &&
    collectRemovalUnsavedFiles(useAppStore.getState, [target]).length === 0
  ) {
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
    if (target.hostId) {
      state.clearWorktreeDeleteState(target.id, target.hostId)
    } else {
      state.clearWorktreeDeleteState(target.id)
    }
  }

  const singleTargetRepo = targets.length === 1 ? resolveTargetRepo(state.repos, targets[0]) : null
  if (targets.length === 1 && !isPairedWebClientWindow()) {
    const offlineDistro = wslOfflineWorkspaceDistro(state, targets[0])
    if (offlineDistro) {
      openWslOfflineWorkspaceForget(state, targets[0], offlineDistro)
      return true
    }
  }
  const missingProjectHostId = singleTargetRepo?.isMissingRepo
    ? getMissingProjectHostId(targets[0])
    : null
  if (missingProjectHostId) {
    openMissingProjectForget(targets[0], missingProjectHostId)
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
          skipDeleteWorktreeConfirm: state.settings?.skipDeleteWorktreeConfirm ?? false
        })
      : null
  if (
    singleTargetConfirmation?.skipConfirm &&
    collectRemovalUnsavedFiles(useAppStore.getState, targets).length === 0
  ) {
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
