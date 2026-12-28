import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { localBranchHasNoUnmergedChanges } from '../../refs/resolution/local-branch-merge-proof'
import { isAnyBranchReservedByWorktreeOperation } from '../../../../shared/git/worktrees/git-worktree-admin'
import { probeBranchUsageFromWorktreeAdmin } from '../../../../shared/git/worktrees/git-worktree-branch-usage'
import { parseWorktreeList } from '../../../../shared/git/worktrees/git-worktree-porcelain-parser'
import { isBranchCheckedOutInWorktreeError } from '../../../../shared/git/branches/git-branch-delete-refusal'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import { distroWorktreeWorkMayStart } from '../catalog/worktree-list-from-records'
import { buildWorktreeAdminOptions } from './missing-worktree-registration-removal'
import {
  branchMovedMessage,
  checkedOutMessage,
  INVALID_BRANCH_NAME_MESSAGE,
  missingSavedCommitMessage
} from '../../../../shared/git/branches/preserved-branch-force-delete-refusal'

import {
  type GitWorktreeExecOptions,
  type RemoveWorktreeOptions,
  gitExecOptions,
  normalizeLocalBranchRef
} from '../worktree-operation-options'
import {
  isProtectedDefaultBranch,
  verifiedMergedBranchMatches
} from './verified-merged-branch-guard'

class BranchCheckedOutError extends Error {
  constructor(branchName: string) {
    super(checkedOutMessage(branchName))
    this.name = 'BranchCheckedOutError'
  }
}

export async function localBranchExists(
  repoPath: string,
  branchName: string,
  options: RemoveWorktreeOptions = {}
): Promise<boolean> {
  try {
    await gitExecFileAsync(
      ['show-ref', '--verify', '--quiet', '--', `refs/heads/${branchName}`],
      gitExecOptions(repoPath, options)
    )
    return true
  } catch (error) {
    // Only show-ref exit 1 proves absence; other errors must fail removal, not skip branch cleanup.
    if (!isShowRefNoMatchError(error)) {
      throw error
    }
    return false
  }
}

export async function deleteBranchAfterWorktreeRemoval(
  repoPath: string,
  branchName: string,
  branchHead: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  if (options.forceBranchDelete === true) {
    // Force delete is reserved for failed-creation rollback.
    try {
      const outcome = await forceDeleteBranchViaGit(repoPath, branchName, options)
      if (outcome === 'checked-out') {
        return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
      }
      return { branchDeleted: true, branchDeleteOutcome: 'deleted' }
    } catch (error) {
      if (!(await localBranchExists(repoPath, branchName, options).catch(() => true))) {
        return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
      }
      const preservedHead =
        (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? branchHead
      console.warn(
        `[git] Preserved local branch "${branchName}" after removing worktree (force delete failed)`,
        error
      )
      return {
        branchDeleted: false,
        branchDeleteOutcome: 'preserved',
        preservedBranch: { branchName, ...(preservedHead ? { head: preservedHead } : {}) }
      }
    }
  }

  const runGit = (args: string[], cwd: string) =>
    gitExecFileAsync(args, gitExecOptions(cwd, options))
  try {
    if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
      return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
    }
    // Read live tip before proving merge so compare-and-delete rejects concurrent commits.
    const liveHead = await readLiveLocalBranchHead(repoPath, branchName, options)
    if (!liveHead) {
      if (!(await localBranchExists(repoPath, branchName, options).catch(() => true))) {
        return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
      }
      throw new Error(`Could not resolve local branch "${branchName}".`)
    }
    // Verified merged review proves this exact commit landed (squash/rebase included); compare-and-delete re-verifies atomically.
    if (verifiedMergedBranchMatches(branchName, liveHead, options.verifiedMergedBranch)) {
      if (await isProtectedDefaultBranch(repoPath, branchName, runGit)) {
        return await preserveLocalBranch(
          repoPath,
          branchName,
          liveHead,
          branchHead,
          options,
          'protected default branch'
        )
      }
      await forceDeleteLocalBranch(repoPath, branchName, liveHead, runGit, options)
      return { branchDeleted: true, branchDeleteOutcome: 'deleted' }
    }
    // Prove merge against base/target refs before deleting: `git branch -d` accepts `@{upstream}` containment.
    const hasNoUnmergedChanges = await localBranchHasNoUnmergedChanges({
      cwd: repoPath,
      branchName,
      branchOid: liveHead,
      refreshRemoteTargets: true,
      options
    })
    if (hasNoUnmergedChanges) {
      await forceDeleteLocalBranch(repoPath, branchName, liveHead, runGit, options)
      return { branchDeleted: true, branchDeleteOutcome: 'deleted' }
    }
    return await preserveLocalBranch(
      repoPath,
      branchName,
      liveHead,
      branchHead,
      options,
      'not fully merged'
    )
  } catch (error) {
    if (error instanceof BranchCheckedOutError || isBranchCheckedOutInWorktreeError(error)) {
      return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
    }
    const preservedHead =
      (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? branchHead
    console.warn(
      `[git] Preserved local branch "${branchName}" after removing worktree (not fully merged)`,
      error
    )
    return {
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName, ...(preservedHead ? { head: preservedHead } : {}) }
    }
  }
}

async function preserveLocalBranch(
  repoPath: string,
  branchName: string,
  liveHead: string,
  branchHead: string,
  options: RemoveWorktreeOptions,
  reason: string
): Promise<RemoveWorktreeResult> {
  // Re-read the live branch tip so preserved-branch compare-and-delete guards never lag behind concurrent commits.
  const preservedHead =
    (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? liveHead ?? branchHead
  console.warn(`[git] Preserved local branch "${branchName}" after removing worktree (${reason})`)
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'preserved',
    preservedBranch: { branchName, ...(preservedHead ? { head: preservedHead } : {}) }
  }
}

export async function readLiveLocalBranchHead(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | undefined> {
  try {
    // `refs/heads/` prevents branch names from looking like flags; `--` would start a pathspec in rev-parse.
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}^{commit}`],
      gitExecOptions(repoPath, options)
    )
    const head = stdout.trim()
    return head.length > 0 ? head : undefined
  } catch {
    return undefined
  }
}

async function forceDeleteBranchViaGit(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions = {}
): Promise<'deleted' | 'checked-out'> {
  try {
    await gitExecFileAsync(['branch', '-D', '--', branchName], gitExecOptions(repoPath, options))
    return 'deleted'
  } catch (error) {
    if (isBranchCheckedOutInWorktreeError(error)) {
      return 'checked-out'
    }
    throw error
  }
}

export async function forceDeleteLocalBranch(
  repoPath: string,
  branchName: string,
  expectedHead: string,
  runGit: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }> = (
    args,
    cwd
  ) => gitExecFileAsync(args, gitExecOptions(cwd, options)),
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  if (!branchName || branchName.includes('\0')) {
    throw new Error(INVALID_BRANCH_NAME_MESSAGE)
  }
  if (!expectedHead) {
    throw new Error(missingSavedCommitMessage(branchName))
  }
  if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
    throw new BranchCheckedOutError(branchName)
  }
  // Compare-and-delete prevents stale actions from deleting a branch that moved.
  try {
    // Wait out packed-refs rewrites instead of killing the pack; --no-deref never deletes a symref target.
    await withRepoRefMaintenancePaused('branch-delete', () =>
      runGit(['update-ref', '--no-deref', '-d', `refs/heads/${branchName}`, expectedHead], repoPath)
    )
  } catch {
    throw new Error(branchMovedMessage(branchName))
  }
  try {
    if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
      throw new BranchCheckedOutError(branchName)
    }
  } catch (error) {
    try {
      const restoreArgs = ['update-ref', '--no-deref', `refs/heads/${branchName}`, expectedHead, '']
      // Omit caller abort signal so a mid-flight cancellation cannot strand the deleted ref.
      await (options.signal
        ? gitExecFileAsync(
            restoreArgs,
            gitExecOptions(repoPath, {
              wslDistro: options.wslDistro,
              spawnOnWorkerThread: options.spawnOnWorkerThread
            })
          )
        : runGit(restoreArgs, repoPath))
    } catch (restoreError) {
      console.warn(
        `[git] Failed to restore local branch "${branchName}" after concurrent checkout`,
        restoreError
      )
    }
    throw error
  }
  try {
    await runGit(['config', '--remove-section', `branch.${branchName}`], repoPath)
  } catch {}
}

async function isLocalBranchCheckedOut(
  repoPath: string,
  branchName: string,
  runGit: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const { adminOptions } = buildWorktreeAdminOptions(repoPath, options)
  const adminUsage = await probeBranchUsageFromWorktreeAdmin(repoPath, branchName, adminOptions)
  if (adminUsage.status === 'free') {
    return false
  }
  if (adminUsage.status === 'in-use') {
    return true
  }
  // Listing would start that distro, and its worktree may hold the branch.
  if (await distroWorktreeWorkMayStart(repoPath, options.wslDistro)) {
    return true
  }
  const { stdout } = await runGit(['worktree', 'list', '--porcelain'], repoPath)
  const worktrees = parseWorktreeList(stdout)
  const foldBranch = adminUsage.caseInsensitive
    ? (name: string) => name.toLowerCase()
    : (name: string) => name
  const watchedBranches = new Set(adminUsage.watchedBranches.map(foldBranch))
  return (
    worktrees.some((worktree) =>
      watchedBranches.has(foldBranch(normalizeLocalBranchRef(worktree.branch)))
    ) ||
    isAnyBranchReservedByWorktreeOperation(
      repoPath,
      adminUsage.watchedBranches,
      worktrees,
      adminOptions,
      adminUsage.caseInsensitive
    )
  )
}
