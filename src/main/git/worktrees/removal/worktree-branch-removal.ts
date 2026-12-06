import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { localBranchHasNoUnmergedChanges } from '../../refs/resolution/local-branch-merge-proof'
import { isAnyBranchReservedByWorktreeOperation } from '../../../../shared/git/worktrees/git-worktree-admin'
import { probeBranchUsageFromWorktreeAdmin } from '../../../../shared/git/worktrees/git-worktree-branch-usage'
import { parseWorktreeList } from '../../../../shared/git/worktrees/git-worktree-porcelain-parser'
import { isBranchCheckedOutInWorktreeError } from '../../../../shared/git/branches/git-branch-delete-refusal'
import { buildWorktreeAdminOptions } from './missing-worktree-registration-removal'

import {
  type GitWorktreeExecOptions,
  type RemoveWorktreeOptions,
  gitExecOptions,
  normalizeLocalBranchRef
} from '../worktree-operation-options'

export async function deleteBranchAfterWorktreeRemoval(
  repoPath: string,
  branchName: string,
  branchHead: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  try {
    // -d protects unmerged commits; force is reserved for failed-creation rollback.
    const branchDeleteResult = await deleteLocalBranchAfterWorktreeRemoval(
      repoPath,
      branchName,
      options.forceBranchDelete === true,
      options
    )
    if (branchDeleteResult === 'checked-out') {
      return {}
    }
    return {}
  } catch (error) {
    // Re-read the live branch tip so preserved-branch compare-and-delete guards never lag behind concurrent commits.
    const preservedHead =
      (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? branchHead
    if (!options.forceBranchDelete && preservedHead) {
      try {
        if (
          await deleteAlreadyMergedBranchAfterSafeDeleteFailure(
            repoPath,
            branchName,
            preservedHead,
            options
          )
        ) {
          return {}
        }
      } catch (alreadyMergedDeleteError) {
        // The worktree is gone; recover with a preserved branch if cleanup raced.
        console.warn(
          `[git] Failed to delete already-merged local branch "${branchName}" after removing worktree`,
          alreadyMergedDeleteError
        )
      }
    }
    // Keep an unmerged/unpublished branch: deleting a worktree must never silently discard commits.
    console.warn(
      `[git] Preserved local branch "${branchName}" after removing worktree (not fully merged)`,
      error
    )
    return { preservedBranch: { branchName, ...(preservedHead ? { head: preservedHead } : {}) } }
  }
}

async function readLiveLocalBranchHead(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | undefined> {
  try {
    // `refs/heads/` prevents branch names from looking like flags; `--` would start a pathspec in rev-parse.
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}`],
      gitExecOptions(repoPath, options)
    )
    const head = stdout.trim()
    return head.length > 0 ? head : undefined
  } catch {
    return undefined
  }
}

async function deleteLocalBranchAfterWorktreeRemoval(
  repoPath: string,
  branchName: string,
  forceBranchDelete: boolean,
  options: GitWorktreeExecOptions = {}
): Promise<'deleted' | 'checked-out'> {
  const deleteFlag = forceBranchDelete ? '-D' : '-d'
  try {
    await gitExecFileAsync(
      ['branch', deleteFlag, '--', branchName],
      gitExecOptions(repoPath, options)
    )
    return 'deleted'
  } catch (error) {
    if (isBranchCheckedOutInWorktreeError(error)) {
      return 'checked-out'
    }
    throw error
  }
}

async function deleteAlreadyMergedBranchAfterSafeDeleteFailure(
  repoPath: string,
  branchName: string,
  branchHead: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  // Squash merges change OIDs; delete only after proving no unmerged tree changes.
  const hasNoUnmergedChanges = await localBranchHasNoUnmergedChanges({
    cwd: repoPath,
    branchName,
    refreshRemoteTargets: true,
    options
  })
  if (!hasNoUnmergedChanges) {
    return false
  }
  await forceDeleteLocalBranch(
    repoPath,
    branchName,
    branchHead,
    (args, cwd) => gitExecFileAsync(args, gitExecOptions(cwd, options)),
    options
  )
  return true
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
    throw new Error('Invalid branch name')
  }
  if (!expectedHead) {
    throw new Error(
      `Cannot force-delete local branch "${branchName}" without the commit Git preserved.`
    )
  }
  if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
    throw new Error(`Local branch "${branchName}" is checked out in another worktree.`)
  }
  // Compare-and-delete prevents stale actions from deleting a branch that moved.
  try {
    // Wait out packed-refs rewrites instead of killing the pack.
    await withRepoRefMaintenancePaused('branch-delete', () =>
      runGit(['update-ref', '-d', `refs/heads/${branchName}`, expectedHead], repoPath)
    )
  } catch {
    throw new Error(
      `Local branch "${branchName}" changed after the workspace was deleted. Review it before deleting it.`
    )
  }
  try {
    if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
      throw new Error(`Local branch "${branchName}" is checked out in another worktree.`)
    }
  } catch (error) {
    try {
      await runGit(['update-ref', `refs/heads/${branchName}`, expectedHead, ''], repoPath)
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
