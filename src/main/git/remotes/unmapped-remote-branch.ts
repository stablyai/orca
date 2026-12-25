import { sourceRefsForTarget } from '../../../shared/git/branches/git-branch-cleanup-fetch'
import { getGitConfigValue } from '../../../shared/git/remotes/git-configured-branch-target'
import type { GitCommandRunner } from '../../../shared/git/remotes/git-effective-upstream'
import { isUnmappedUpstreamError } from '../../../shared/git/remotes/git-remote-error'
import { getGitCurrentBranchName } from '../../../shared/git/refs/git-current-branch'
import { isMissingRemoteRefGitError } from '../../../shared/git/refs/git-missing-remote-ref'
import type { GitPushTarget } from '../../../shared/worktree/types'
import {
  buildNarrowForkFetchRefspec,
  getRemoteFetchRefspecs,
  remoteHasUrl
} from '../refs/fork-remotes/fork-remote-refspec'

type RemoteBranch = Pick<GitPushTarget, 'remoteName' | 'branchName'>

/** Bare, shallow and single-branch clones fetch few branches, so Git keeps no origin/<branch> for the rest. */
export async function isUnmappedRemoteBranch(
  runGit: GitCommandRunner,
  worktreePath: string,
  { remoteName, branchName }: RemoteBranch
): Promise<boolean> {
  const refspecs = await getRemoteFetchRefspecs(runGit, worktreePath, remoteName)
  const sources = sourceRefsForTarget(refspecs, `refs/remotes/${remoteName}/${branchName}`)
  return (
    !sources.includes(`refs/heads/${branchName}`) &&
    (await remoteHasUrl(runGit, worktreePath, remoteName))
  )
}

/** Lets one push record where the branch went, without touching the user's fetch rules. */
export async function unmappedBranchPushConfigArgs(
  runGit: GitCommandRunner,
  worktreePath: string,
  remoteName: string,
  refspec: string
): Promise<string[]> {
  const branchName =
    refspec === 'HEAD'
      ? await getGitCurrentBranchName(runGit)
      : refspec.replace(/^HEAD:(?:refs\/heads\/)?/, '')
  if (
    !branchName ||
    !(await isUnmappedRemoteBranch(runGit, worktreePath, { remoteName, branchName }))
  ) {
    return []
  }
  return ['-c', `remote.${remoteName}.fetch=${buildNarrowForkFetchRefspec(remoteName, branchName)}`]
}

async function readUnmappedUpstream(runGit: GitCommandRunner): Promise<RemoteBranch | null> {
  try {
    await runGit(['rev-parse', '--symbolic-full-name', 'HEAD@{u}'])
    return null
  } catch (error) {
    const branch = isUnmappedUpstreamError(error) ? await getGitCurrentBranchName(runGit) : null
    const remoteName = branch && (await getGitConfigValue(runGit, `branch.${branch}.remote`))
    const mergeRef = branch && (await getGitConfigValue(runGit, `branch.${branch}.merge`))
    return remoteName && mergeRef?.startsWith('refs/heads/')
      ? { remoteName, branchName: mergeRef.slice('refs/heads/'.length) }
      : null
  }
}

/** Git's own fetch skips an unmapped branch, so its record would stay at the last push. */
export async function refreshUnmappedBranch(
  runGit: GitCommandRunner,
  worktreePath: string,
  target?: RemoteBranch
): Promise<void> {
  const branch = target ?? (await readUnmappedUpstream(runGit))
  if (!branch || !(await isUnmappedRemoteBranch(runGit, worktreePath, branch))) {
    return
  }
  const trackingRef = `refs/remotes/${branch.remoteName}/${branch.branchName}`
  try {
    // A wildcard could download the history of every branch that shares this prefix.
    const refspec = `+refs/heads/${branch.branchName}:${trackingRef}`
    await runGit(['fetch', '--end-of-options', branch.remoteName, refspec])
  } catch (error) {
    if (!isMissingRemoteRefGitError(error)) {
      throw error
    }
    await runGit(['update-ref', '-d', trackingRef])
  }
}
