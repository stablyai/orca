import { pruneGitWorktrees } from './worktree-prune-guard'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { localBranchHasNoUnmergedChanges } from '../../refs/resolution/local-branch-merge-proof'
import { isBranchReservedByWorktreeOperation } from '../../../../shared/git/worktrees/git-worktree-admin'
import { parseWorktreeList } from '../../../../shared/git/worktrees/git-worktree-porcelain-parser'
import { isBranchCheckedOutInWorktreeError } from '../../../../shared/git/branches/git-branch-delete-refusal'
import { listWorktreeGraphSharedStrict } from '../catalog/worktree-scan-cache'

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
    if (!options.forceBranchDelete && branchHead) {
      try {
        if (
          await deleteAlreadyMergedBranchAfterSafeDeleteFailure(
            repoPath,
            branchName,
            branchHead,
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
    return { preservedBranch: { branchName, ...(branchHead ? { head: branchHead } : {}) } }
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
    if (!isBranchCheckedOutInWorktreeError(error)) {
      throw error
    }
  }

  try {
    // Prune only when stale admin data may block branch deletion.
    await pruneGitWorktrees(gitExecOptions(repoPath, options))
  } catch (error) {
    console.warn(`[git] Failed to prune worktrees before deleting branch "${branchName}"`, error)
    return 'checked-out'
  }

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
  // Squash merges change OIDs; check local refs (including already-fetched remote-tracking refs)
  // offline first so already-merged branches skip a synchronous network fetch.
  const hasNoUnmergedChanges =
    (await localBranchHasNoUnmergedChanges({
      cwd: repoPath,
      branchName,
      refreshRemoteTargets: false,
      options
    })) ||
    (await localBranchHasNoUnmergedChanges({
      cwd: repoPath,
      branchName,
      refreshRemoteTargets: true,
      options
    }))
  if (!hasNoUnmergedChanges) {
    return false
  }
  await forceDeleteLocalBranch(repoPath, branchName, branchHead, undefined, options)
  return true
}

export async function forceDeleteLocalBranch(
  repoPath: string,
  branchName: string,
  expectedHead: string,
  runGit?: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  const execGit =
    runGit ??
    ((args: string[], cwd: string) => gitExecFileAsync(args, gitExecOptions(cwd, options)))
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
      execGit(['update-ref', '-d', `refs/heads/${branchName}`, expectedHead], repoPath)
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
      await execGit(['update-ref', `refs/heads/${branchName}`, expectedHead, ''], repoPath)
    } catch (restoreError) {
      console.warn(
        `[git] Failed to restore local branch "${branchName}" after concurrent checkout`,
        restoreError
      )
    }
    throw error
  }
  try {
    await execGit(['config', '--remove-section', `branch.${branchName}`], repoPath)
  } catch {}
}

async function isLocalBranchCheckedOut(
  repoPath: string,
  branchName: string,
  runGit:
    | ((args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>)
    | undefined,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const worktrees = runGit
    ? parseWorktreeList((await runGit(['worktree', 'list', '--porcelain'], repoPath)).stdout)
    : await listWorktreeGraphSharedStrict(repoPath, options)
  return (
    worktrees.some((worktree) => normalizeLocalBranchRef(worktree.branch) === branchName) ||
    isBranchReservedByWorktreeOperation(repoPath, branchName, worktrees, options)
  )
}
