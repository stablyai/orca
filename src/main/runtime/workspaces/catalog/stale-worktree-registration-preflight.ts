import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from './runtime-worktree-selection'
import {
  assertPreflightUnlocked,
  verifyStaleRemoval
} from '../../../workspaces/removal/registered-local-worktree-preflight'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import {
  isMissingPrunableWorktreeRegistration,
  isPrunableGitFileWorktree
} from '../../../workspaces/removal/worktree-prunable-git-file'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { removeUnusedCreatedBranch } from '../../../workspaces/removal/unused-created-branch-removal'
import { cleanupUnusedWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-reconciliation'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import type { CallerStopAccepted } from '../removal/reply-before-caller-stop'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions
} from '../task-folder/project-worktree-companion-cleanup'
import { assertRuntimeWorktreeRemovalTargetUnchanged } from '../removal/runtime-worktree-removal-target'
import { isLocalRuntimeWorktreePathMissing } from './runtime-worktree-filesystem'

export async function tryRemoveRuntimeStaleWorktreeRegistration(args: {
  store: RuntimeStore
  repo: Repo
  removalTarget: RuntimeWorktreeRemovalTarget
  registeredWorktree: GitWorktreeInfo
  removedMeta: WorktreeMeta | undefined
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
  removedPushTarget: GitPushTarget | undefined
  removalHostId: ExecutionHostId
  deleteBranch: boolean
  force: boolean
  allowUnverifiedPtyStop?: boolean
  isArchive: boolean
  requireMissingCheckout?: boolean
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  /** `accepted` is what an early reply to a caller inside the target reports (replyBeforeCallerStop). */
  stopPtys: (worktreeId?: string, allow?: boolean, accepted?: CallerStopAccepted) => Promise<void>
  retirePreservedBranch?: () => void
  rememberPreservedBranch: (result: RemoveWorktreeResult) => void
  purgeRemovedWorktree: () => Promise<void>
  notifyWorktreesChanged: () => void
}): Promise<RemoveWorktreeResult | null> {
  if (!args.isArchive) {
    assertPreflightUnlocked(args.registeredWorktree, args.force, true)
  }
  if (args.requireMissingCheckout === true) {
    if (
      !(await isMissingPrunableWorktreeRegistration(
        args.registeredWorktree,
        args.localWorktreeGitOptions
      ))
    ) {
      return { replacementCheckoutAtPath: true }
    }
  } else if (
    args.isArchive ||
    !(await isStaleLocalWorktreeRegistration(
      args.registeredWorktree,
      args.force,
      args.removedMeta,
      args.localWorktreeGitOptions
    ))
  ) {
    return null
  }
  await assertStoredWorktreeCompanionsClean(
    args.store,
    args.removalTarget.id,
    args.registeredWorktree.path,
    args.force,
    args.removalHostId,
    args.allowUnverifiedPtyStop
  )
  const archiveSkipped = async () =>
    (await hasEffectiveArchiveScriptAsync(args.repo))
      ? { archiveHookSkipped: { reason: 'checkout-missing' as const } }
      : {}
  const gate = await args.acquireWatcherRemoval(args.registeredWorktree.path)
  let removalCompleted = false
  let removalResult: RemoveWorktreeResult
  try {
    if (!args.requireMissingCheckout) {
      await verifyStaleRemoval(
        args.repo,
        args.registeredWorktree.path,
        args.localWorktreeGitOptions,
        { force: args.force, canSkip: true, discardSubmoduleWork: args.allowUnverifiedPtyStop }
      )
      await args.stopPtys(undefined, undefined, archiveSkipped)
    }
    await assertRuntimeWorktreeRemovalTargetUnchanged(args.store, args.removalTarget)
    removalResult = await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath: args.registeredWorktree.path,
      repoPath: args.repo.path,
      localWorktreeGitOptions: args.localWorktreeGitOptions,
      registeredWorktree: args.registeredWorktree,
      deleteBranch: args.deleteBranch,
      force: args.force,
      discardSubmoduleWork: args.allowUnverifiedPtyStop === true,
      requireMissingCheckout: args.requireMissingCheckout === true
    })
    if (removalResult.replacementCheckoutAtPath) {
      return removalResult
    }
    args.retirePreservedBranch?.()
    removalCompleted = true
  } finally {
    await gate.finish(removalCompleted)
  }
  if (args.requireMissingCheckout) {
    await args.stopPtys(undefined, undefined, archiveSkipped)
  }
  await removeUnusedCreatedBranch({
    repoPath: args.repo.path,
    worktree: args.registeredWorktree,
    createdBranch: args.removedMeta?.createdBranch,
    deleteBranch: args.deleteBranch,
    gitOptions: args.localWorktreeGitOptions
  })
  await cleanupUnusedWorktreePushTargetRemote(
    args.repo.path,
    args.removalTarget.id,
    {
      pushTarget: args.removedPushTarget,
      instanceId: args.removalTarget.instanceId ?? args.removedMeta?.instanceId
    },
    args.store,
    args.localWorktreeGitOptions
  )
  args.rememberPreservedBranch(removalResult)
  clearFailedWorktreeRemovalRecord(args.removalTarget.id)
  await cleanupStoredWorktreeCompanions(
    args.store,
    args.removalTarget.id,
    args.registeredWorktree.path,
    {
      discardSubmoduleWork: args.allowUnverifiedPtyStop,
      force: args.force,
      deleteBranch: args.deleteBranch,
      hostId: args.removalHostId
    }
  )
  await args.purgeRemovedWorktree()
  args.notifyWorktreesChanged()
  return (await hasEffectiveArchiveScriptAsync(args.repo))
    ? { ...removalResult, archiveHookSkipped: { reason: 'checkout-missing' as const } }
    : (removalResult ?? {})
}

export async function isStaleLocalWorktreeRegistration(
  registeredWorktree: GitWorktreeInfo,
  force: boolean,
  removedMeta: WorktreeMeta | undefined,
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
): Promise<boolean | undefined> {
  const canonicalWorktreePath = registeredWorktree.path
  return (
    !usesNativeWindowsRemoval(canonicalWorktreePath, localWorktreeGitOptions) &&
    ((await isPrunableGitFileWorktree(registeredWorktree, localWorktreeGitOptions)) ||
      (force === true &&
        process.platform === 'win32' &&
        (isWindowsAbsolutePathLike(canonicalWorktreePath) || !!localWorktreeGitOptions.wslDistro) &&
        removedMeta &&
        (await isLocalRuntimeWorktreePathMissing(canonicalWorktreePath, localWorktreeGitOptions))))
  )
}
