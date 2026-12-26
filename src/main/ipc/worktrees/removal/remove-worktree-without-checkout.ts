import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { verifyStaleRemoval } from '../../../workspaces/removal/registered-local-worktree-preflight'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { cleanupUnusedWorktreePushTargetRemote, notifyWorktreesChanged } from '../worktree-remote'
import { rememberPreservedBranchCleanupTarget } from './preserved-branch-cleanup'
import { invalidateAuthorizedRootsCache } from './registered-worktree-roots-cache'
import {
  removeDeletedCheckoutMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'

type CheckoutlessRemoval = {
  context: WorktreeIpcContext
  args: RemoveWorktreeArgs
  repo: Repo
  repoId: string
  registeredWorktree: GitWorktreeInfo
  removalHostId: ExecutionHostId
  removedMeta: WorktreeMeta | undefined
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
  deleteBranch: boolean
}

/** Removes a worktree Git still lists but whose checkout is gone, so only records are left to clear. */
export async function removeWorktreeWithoutCheckout({
  context,
  args,
  repo,
  repoId,
  registeredWorktree,
  removalHostId,
  removedMeta,
  localWorktreeGitOptions,
  deleteBranch
}: CheckoutlessRemoval): Promise<RemoveWorktreeResult> {
  const { store, runtime } = context
  const canonicalWorktreePath = registeredWorktree.path
  await assertStoredWorktreeCompanionsClean(
    store,
    args.worktreeId,
    canonicalWorktreePath,
    args.force,
    removalHostId,
    args.allowUnverifiedPtyStop
  )
  const removalGate = await runtime.acquireFileWatcherRemoval(canonicalWorktreePath)
  let removalCompleted = false
  let removalResult: RemoveWorktreeResult
  const stopSessions = () =>
    stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
      allowUnverifiedStop: args.allowUnverifiedPtyStop
    })
  try {
    if (!args.requireMissingCheckout) {
      await verifyStaleRemoval(repo, canonicalWorktreePath, localWorktreeGitOptions, {
        force: args.force ?? false,
        discardSubmoduleWork: args.allowUnverifiedPtyStop
      })
      await stopSessions()
    }
    removalResult = await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath,
      repoPath: repo.path,
      localWorktreeGitOptions,
      registeredWorktree,
      deleteBranch,
      force: args.force === true,
      discardSubmoduleWork: args.allowUnverifiedPtyStop === true,
      requireMissingCheckout: args.requireMissingCheckout === true
    })
    if (removalResult.replacementCheckoutAtPath) {
      return removalResult
    }
    removalCompleted = true
  } finally {
    await removalGate.finish(removalCompleted)
  }
  if (args.requireMissingCheckout) {
    await stopSessions()
  }
  await cleanupUnusedWorktreePushTargetRemote(
    repo.path,
    args.worktreeId,
    removedMeta,
    store,
    localWorktreeGitOptions
  )
  rememberPreservedBranchCleanupTarget(
    args.worktreeId,
    removalHostId,
    removalResult,
    registeredWorktree.head,
    removedMeta?.pushTarget
  )
  runtime.clearOptimisticReconcileToken(args.worktreeId)
  clearFailedWorktreeRemovalRecord(args.worktreeId)
  await cleanupStoredWorktreeCompanions(store, args.worktreeId, canonicalWorktreePath, {
    discardSubmoduleWork: args.allowUnverifiedPtyStop,
    force: args.force,
    deleteBranch,
    hostId: removalHostId
  })
  await removeDeletedCheckoutMetadataAndTransientState(
    { store, runtime },
    args.worktreeId,
    removalHostId,
    args.snapshotPruneBatchId
  )
  const hasArchiveScript = await hasEffectiveArchiveScriptAsync(repo)
  invalidateAuthorizedRootsCache()
  notifyWorktreesChanged(context.mainWindow, repoId)
  return {
    ...removalResult,
    ...(hasArchiveScript ? { archiveHookSkipped: { reason: 'checkout-missing' } } : {})
  }
}
