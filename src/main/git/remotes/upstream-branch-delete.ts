import { normalizeGitErrorMessage } from '../../../shared/git/remotes/git-remote-error'
import { resolveEffectiveGitUpstream } from '../../../shared/git/remotes/git-effective-upstream'
import { getGitCurrentBranchName } from '../../../shared/git/refs/git-current-branch'
import type {
  GitDeleteUpstreamBranchRequest,
  GitDeleteUpstreamBranchResult
} from '../../../shared/git/remotes/git-upstream-branch-delete'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { runWithGitReadCacheInvalidation } from '../source-control/git-read-cache-invalidation'
import { clearEffectiveUpstreamStatusCachesForWorktree } from '../source-control/upstream/effective-upstream-status-cache'

async function readRemoteDefaultBranch(
  runGit: (args: string[]) => Promise<{ stdout: string }>,
  remoteName: string
): Promise<string | null> {
  try {
    const { stdout } = await runGit(['symbolic-ref', '--quiet', `refs/remotes/${remoteName}/HEAD`])
    const prefix = `refs/remotes/${remoteName}/`
    const ref = stdout.trim()
    return ref.startsWith(prefix) ? ref.slice(prefix.length) || null : null
  } catch {
    return null
  }
}

/** Deletes the checked-out branch's upstream on its remote, e.g. after its review merged. */
export async function gitDeleteUpstreamBranch(
  worktreePath: string,
  request: GitDeleteUpstreamBranchRequest,
  options: GitRuntimeOptions = {}
): Promise<GitDeleteUpstreamBranchResult> {
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  const runGit = (args: string[]) => gitExecFileAsync(args, gitOptions)
  const currentBranch = await getGitCurrentBranchName(runGit)
  if (!currentBranch || currentBranch !== request.localBranch) {
    throw new Error('The checked-out branch changed. Refresh and try again.')
  }
  const upstream = await resolveEffectiveGitUpstream(runGit)
  if (!upstream?.remoteName) {
    throw new Error('This branch has no remote branch to delete.')
  }
  const { remoteName, branchName } = upstream
  const protectedBranches = new Set(
    [request.baseBranch, await readRemoteDefaultBranch(runGit, remoteName)].filter(Boolean)
  )
  if (protectedBranches.has(branchName)) {
    throw new Error(`Orca will not delete ${remoteName}/${branchName}, the base branch.`)
  }
  const remoteRef = `refs/heads/${branchName}`
  try {
    // A full-ref delete of a missing branch still reports [deleted]; ask the remote first.
    const { stdout } = await runGit(['ls-remote', remoteName, remoteRef])
    if (!stdout.split(/\r?\n/).some((line) => line.endsWith(`\t${remoteRef}`))) {
      return { status: 'already-deleted', remoteName, branchName }
    }
    await runWithGitReadCacheInvalidation(() =>
      gitExecFileAsync(['push', remoteName, '--delete', remoteRef], gitOptions)
    )
    return { status: 'deleted', remoteName, branchName }
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  } finally {
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
  }
}
