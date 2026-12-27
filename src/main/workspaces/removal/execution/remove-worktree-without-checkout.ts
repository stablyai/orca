import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import type { LocalProjectWorktreeGitOptions } from '../../execution-host/project-runtime-git-options'
import { removeStaleLocalWorktreeRegistration } from '../local-worktree-removal-recovery'
import { verifyStaleRemoval } from '../registered-local-worktree-preflight'
import { clearFailedWorktreeRemovalRecord } from '../worktree-removal-table'
import { cleanupUnusedWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-reconciliation'
import { removeUnusedCreatedBranch } from '../unused-created-branch-removal'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import { invalidateAuthorizedRootsCache } from '../../authorized-roots/registered-worktree-roots-cache'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { rememberPreservedBranchCleanupTarget } from './preserved-branch-cleanup'
import {
  removeDeletedCheckoutMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'

type CheckoutlessRemoval = {
  context: WorktreeRemovalContext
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
  const removalGate = await runtime.parts.commands.acquireFileWatcherRemoval(canonicalWorktreePath)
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
  await removeUnusedCreatedBranch({
    repoPath: repo.path,
    worktree: registeredWorktree,
    createdBranch: removedMeta?.createdBranch,
    deleteBranch,
    gitOptions: localWorktreeGitOptions
  })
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
