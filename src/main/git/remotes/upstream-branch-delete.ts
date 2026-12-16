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

/** A refusal by Orca itself; its message is already final, so Git error mapping must not rewrite it. */
class UpstreamDeleteRefusal extends Error {}

type RemoteBranchState = { defaultBranch: string | null; branchExists: boolean }

/** Reads the live remote, because a fetch never refreshes the local refs/remotes/<remote>/HEAD. */
async function readLiveRemoteBranchState(
  runGit: (args: string[]) => Promise<{ stdout: string }>,
  remoteName: string,
  remoteRef: string
): Promise<RemoteBranchState> {
  const { stdout } = await runGit(['ls-remote', '--symref', remoteName, 'HEAD', remoteRef])
  let defaultBranch: string | null = null
  let branchExists = false
  for (const line of stdout.split(/\r?\n/)) {
    const symref = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line)
    if (symref) {
      defaultBranch = symref[1]
    } else if (line.endsWith(`\t${remoteRef}`)) {
      // A full-ref delete of a missing branch still reports [deleted], so existence is checked here.
      branchExists = true
    }
  }
  return { defaultBranch, branchExists }
}

async function readRemoteUrls(
  runGit: (args: string[]) => Promise<{ stdout: string }>,
  remoteName: string,
  push: boolean
): Promise<string[]> {
  const args = ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', remoteName]
  const { stdout } = await runGit(args)
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort()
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
  const remoteRef = `refs/heads/${branchName}`
  try {
    // Why: the checks below read the fetch URL, so a different push URL could delete elsewhere.
    const fetchUrls = await readRemoteUrls(runGit, remoteName, false)
    const pushUrls = await readRemoteUrls(runGit, remoteName, true)
    if (fetchUrls.join('\n') !== pushUrls.join('\n')) {
      throw new UpstreamDeleteRefusal(
        `Orca will not delete on ${remoteName}: it pushes to a different URL.`
      )
    }
    const remote = await readLiveRemoteBranchState(runGit, remoteName, remoteRef)
    if (!remote.defaultBranch) {
      throw new UpstreamDeleteRefusal(`Orca could not read the default branch of ${remoteName}.`)
    }
    if (branchName === request.baseBranch || branchName === remote.defaultBranch) {
      throw new UpstreamDeleteRefusal(
        `Orca will not delete ${remoteName}/${branchName}, the base branch.`
      )
    }
    if (!remote.branchExists) {
      return { status: 'already-deleted', remoteName, branchName }
    }
    await runWithGitReadCacheInvalidation(() =>
      gitExecFileAsync(['push', remoteName, '--delete', remoteRef], gitOptions)
    )
    return { status: 'deleted', remoteName, branchName }
  } catch (error) {
    if (error instanceof UpstreamDeleteRefusal) {
      throw error
    }
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  } finally {
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
  }
}
