import { removeWorktree } from '../../../git/worktrees/removal/worktree-removal'
import { invalidateSparseCheckoutState } from '../../../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import { tryRemoveEmptyHostDirectory } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import { cleanupCompanionMembersForWorktree } from '../task-folder/project-worktree-companion-cleanup'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  resolveWorktreeRemovalHome,
  type WorktreeRemovalRoute
} from '../../../workspaces/removal/worktree-removal-execution-host-route'
import { removeLocalWorktreePath } from '../../../workspaces/removal/local-worktree-filesystem'
import {
  assertNoWorktreeResidentProcesses,
  type WorkspaceProcessesPolicy
} from '../../../workspaces/removal/worktree-resident-processes'
import { removedCheckoutPaths } from '../task-folder/removed-checkout-paths'
import { provesLocalOrphanedWorktree } from '../../../workspaces/removal/local-orphaned-worktree-proof'
import {
  captureAcceptedCheckoutGuard,
  proveOrphanedCheckoutGuard,
  readCheckoutMarkerState,
  readCheckoutRootState,
  type ProvenOrphanCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import { cleanupUnusedWorktreePushTargetRemote } from '../../../ipc/worktrees/worktree-remote'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  canCleanupUnregisteredOrcaWorktreeDirectory,
  isDangerousWorktreeRemovalPath,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE,
  UNREGISTERED_MISSING_WORKTREE_MESSAGE
} from '../../../workspaces/removal/worktree-removal-safety'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import { assertRuntimeWorktreeRemovalTargetUnchanged } from './runtime-worktree-removal-target'
import { isLocalRuntimeWorktreePathMissing } from '../catalog/runtime-worktree-filesystem'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import type { CallerStopAccepted, CallerStopAcceptedFields } from './reply-before-caller-stop'

type RemovalGate = { finish: (removed: boolean) => Promise<void> }

export async function removeRuntimeUnregisteredWorktree(args: {
  repo: Repo
  target: RuntimeWorktreeRemovalTarget
  registeredWorktrees: readonly GitWorktreeInfo[]
  removedMeta: WorktreeMeta | undefined
  removedPushTarget: GitPushTarget | undefined
  force: boolean
  allowUnverifiedPtyStop: boolean
  requireMissingCheckout?: boolean
  workspaceProcesses?: WorkspaceProcessesPolicy
  /** One resolved host for the whole removal. */
  route: WorktreeRemovalRoute
  localOptions: LocalProjectWorktreeGitOptions
  store: RuntimeStore
  acquireWatcherRemoval: (path: string) => Promise<RemovalGate>
  /** `accepted` is what an early reply to a caller inside the target reports (replyBeforeCallerStop). */
  stopPtys: (worktreeId: string, allow: boolean, accepted?: CallerStopAccepted) => Promise<void>
  finishRemoval: () => void | Promise<void>
}): Promise<RemoveWorktreeResult> {
  const { repo, target, registeredWorktrees, removedMeta, route } = args
  const removalHome = resolveWorktreeRemovalHome(route)
  let orphanGuard: ProvenOrphanCheckoutGuard | null = null
  if (
    !args.requireMissingCheckout &&
    canCleanupUnregisteredOrcaWorktreeDirectory({ meta: removedMeta })
  ) {
    if (!isDangerousWorktreeRemovalPath(target.path, repo.path, removalHome)) {
      orphanGuard = await proveOrphanedCheckoutGuard(target.path, args.localOptions, () =>
        provesLocalOrphanedWorktree(target.path, repo.path, args.localOptions, removalHome)
      )
    }
  }
  const canCleanOrphanedDirectory = orphanGuard !== null
  const native = usesNativeWindowsRemoval(target.path, args.localOptions)
  const markerAbsent =
    !args.requireMissingCheckout &&
    !canCleanOrphanedDirectory &&
    (await readCheckoutMarkerState(target.path, args.localOptions)).kind === 'absent'
  if (
    !args.requireMissingCheckout &&
    (canCleanOrphanedDirectory || (native && removedMeta && !markerAbsent))
  ) {
    assertWorktreeDoesNotContainRegisteredWorktree(target.path, registeredWorktrees)
    if (canCleanOrphanedDirectory && !args.force) {
      throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
    }
    const deletionGuard: ProvenOrphanCheckoutGuard = orphanGuard ?? {
      markerLast: true,
      ...(await captureAcceptedCheckoutGuard(target.path, args.localOptions, target.checkoutGuard))
        .markerOptions
    }

    await deleteUnregisteredDirectory(args, deletionGuard)
    return (await hasEffectiveArchiveScriptAsync(repo))
      ? { archiveHookSkipped: { reason: 'not-attempted' } }
      : {}
  }
  const pathMissing = args.requireMissingCheckout
    ? (await readCheckoutRootState(target.path, args.localOptions)).kind === 'absent'
    : await isLocalRuntimeWorktreePathMissing(target.path, args.localOptions)
  if (args.requireMissingCheckout && !pathMissing) {
    return { replacementCheckoutAtPath: true }
  }
  if (pathMissing) {
    if (!args.force && !removedMeta) {
      throw new Error(UNREGISTERED_MISSING_WORKTREE_MESSAGE)
    }
    // The checkout is gone, but its Git companions are still deleted below.
    await assertNoWorktreeResidentProcesses(
      removedCheckoutPaths(target.path, removedMeta?.taskFolderMembers),
      args.workspaceProcesses ?? {},
      'remote'
    )
    const gate = await args.acquireWatcherRemoval(target.path)
    let finalized = false
    try {
      await args.stopPtys(target.id, args.allowUnverifiedPtyStop, () =>
        archiveSkippedFields(repo, 'checkout-missing')
      )
      if (
        args.requireMissingCheckout &&
        (await readCheckoutRootState(target.path, args.localOptions)).kind !== 'absent'
      ) {
        return { replacementCheckoutAtPath: true }
      }
      if (removedMeta?.taskFolderRoot && removedMeta.taskFolderMembers) {
        await cleanupCompanionMembersForWorktree({
          taskFolderRoot: removedMeta.taskFolderRoot,
          members: removedMeta.taskFolderMembers,
          anchorCheckoutPath: target.path,
          force: args.force,
          deleteBranch: removedMeta.preserveBranchOnDelete !== true,
          isRetry: true,
          onRemainingMembers: (remaining) => {
            args.store.setWorktreeMeta(
              hostWorktreeTarget({ id: target.id, hostId: route.hostId }),
              {
                taskFolderMembers: remaining
              }
            )
          }
        })
      }
      try {
        await cleanupPushTarget(args)
      } finally {
        // Deleting an archived workspace forgets it; the purge keeps only rows still marked.
        if (removedMeta?.archivedCheckout) {
          args.store.setWorktreeMeta(hostWorktreeTarget({ id: target.id, hostId: route.hostId }), {
            archivedCheckout: undefined
          })
        }
        clearFailedWorktreeRemovalRecord(target.id)
        invalidateSparseCheckoutState(repo.path, target.path)
        await args.finishRemoval()
        finalized = true
      }
    } finally {
      await gate.finish(finalized)
    }
    return (await hasEffectiveArchiveScriptAsync(repo))
      ? { archiveHookSkipped: { reason: 'checkout-missing' } }
      : {}
  }
  if (
    removedMeta &&
    !isDangerousWorktreeRemovalPath(target.path, repo.path, removalHome) &&
    (await readCheckoutMarkerState(target.path, args.localOptions)).kind === 'absent'
  ) {
    assertWorktreeDoesNotContainRegisteredWorktree(target.path, registeredWorktrees)
    const gate = await args.acquireWatcherRemoval(target.path)
    let completed = false
    try {
      await assertNoWorktreeResidentProcesses(target.path, args.workspaceProcesses ?? {}, 'remote')
      await args.stopPtys(target.id, args.allowUnverifiedPtyStop, () =>
        archiveSkippedFields(repo, 'checkout-missing')
      )
      await assertRuntimeWorktreeRemovalTargetUnchanged(args.store, target)
      await tryRemoveEmptyHostDirectory(target.path, args.localOptions)
      if ((await readCheckoutMarkerState(target.path, args.localOptions)).kind !== 'absent') {
        throw new Error(`Worktree path appeared during deletion: ${target.path}. Retry deletion.`)
      }
      completed = true
      try {
        await cleanupPushTarget(args)
      } finally {
        if (removedMeta.archivedCheckout) {
          args.store.setWorktreeMeta(hostWorktreeTarget({ id: target.id, hostId: route.hostId }), {
            archivedCheckout: undefined
          })
        }
        clearFailedWorktreeRemovalRecord(target.id)
        invalidateSparseCheckoutState(repo.path, target.path)
        await args.finishRemoval()
      }
    } finally {
      await gate.finish(completed)
    }
    return (await hasEffectiveArchiveScriptAsync(repo))
      ? { archiveHookSkipped: { reason: 'checkout-missing' } }
      : {}
  }
  throw new Error(`Refusing to delete unregistered worktree path: ${target.path}`)
}

async function deleteUnregisteredDirectory(
  args: Parameters<typeof removeRuntimeUnregisteredWorktree>[0],
  deletionGuard: ProvenOrphanCheckoutGuard
): Promise<void> {
  const gate = await args.acquireWatcherRemoval(args.target.path)
  let completed = false
  try {
    await assertNoWorktreeResidentProcesses(
      args.target.path,
      args.workspaceProcesses ?? {},
      'remote'
    )
    await args.stopPtys(args.target.id, args.allowUnverifiedPtyStop, () =>
      archiveSkippedFields(args.repo, 'not-attempted')
    )
    await assertRuntimeWorktreeRemovalTargetUnchanged(args.store, args.target)
    await (usesNativeWindowsRemoval(args.target.path, args.localOptions)
      ? removeWorktree(args.repo.path, args.target.path, args.force, {
          ...args.localOptions,
          ...deletionGuard,
          deleteBranch: false,
          knownRemovedWorktree: null
        })
      : removeLocalWorktreePath(args.target.path, args.localOptions, undefined, deletionGuard))
    completed = true
    try {
      await cleanupPushTarget(args)
    } finally {
      clearFailedWorktreeRemovalRecord(args.target.id)
      invalidateSparseCheckoutState(args.repo.path, args.target.path)
      await args.finishRemoval()
    }
  } finally {
    await gate.finish(completed)
  }
}

async function cleanupPushTarget(
  args: Parameters<typeof removeRuntimeUnregisteredWorktree>[0]
): Promise<void> {
  await cleanupUnusedWorktreePushTargetRemote(
    args.repo.path,
    args.target.id,
    args.removedPushTarget,
    args.store,
    args.localOptions
  )
}

/** The archive warning this path reports at the end, read early only for an early reply. */
async function archiveSkippedFields(
  repo: Parameters<typeof hasEffectiveArchiveScriptAsync>[0],
  reason: 'not-attempted' | 'checkout-missing'
): Promise<CallerStopAcceptedFields> {
  return (await hasEffectiveArchiveScriptAsync(repo)) ? { archiveHookSkipped: { reason } } : {}
}
