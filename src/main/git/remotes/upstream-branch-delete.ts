import { normalizeGitErrorMessage } from '../../../shared/git/remotes/git-remote-error'
import {
  type EffectiveGitUpstream,
  resolveEffectiveGitUpstream
} from '../../../shared/git/remotes/git-effective-upstream'
import { getConfiguredBranchRemoteUpstream } from '../../../shared/git/remotes/git-configured-branch-target'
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

type RemoteBranchState = { defaultBranch: string | null; branchSha: string | null }

/** Reads the live remote, because a fetch never refreshes the local refs/remotes/<remote>/HEAD. */
async function readLiveRemoteBranchState(
  runGit: (args: string[]) => Promise<{ stdout: string }>,
  remoteName: string,
  remoteRef: string
): Promise<RemoteBranchState> {
  const { stdout } = await runGit(['ls-remote', '--symref', remoteName, 'HEAD', remoteRef])
  let defaultBranch: string | null = null
  let branchSha: string | null = null
  for (const line of stdout.split(/\r?\n/)) {
    const symref = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line)
    if (symref) {
      defaultBranch = symref[1]
    } else if (line.endsWith(`\t${remoteRef}`)) {
      // A full-ref delete of a missing branch still reports [deleted], so existence is checked here.
      branchSha = line.slice(0, line.indexOf('\t'))
    }
  }
  return { defaultBranch, branchSha }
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

/**
 * The upstream to delete for the validated branch. Why: after a delete or `fetch --prune`, the
 * tracking ref is gone but branch.<name>.remote/merge remain; a retry must still find that target
 * so the live probe can report already-deleted.
 */
async function resolveUpstreamToDelete(
  runGit: (args: string[]) => Promise<{ stdout: string }>,
  localBranch: string
): Promise<EffectiveGitUpstream | null> {
  const effective = await resolveEffectiveGitUpstream(runGit, localBranch)
  if (effective?.remoteName) {
    return effective
  }
  return getConfiguredBranchRemoteUpstream(runGit, localBranch, async () => true)
}

/** Deletes the checked-out branch's upstream on its remote, e.g. after its review merged. */
export async function gitDeleteUpstreamBranch(
  worktreePath: string,
  request: GitDeleteUpstreamBranchRequest,
  options: GitRuntimeOptions = {}
): Promise<GitDeleteUpstreamBranchResult> {
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  const runGit = (args: string[]) => gitExecFileAsync(args, gitOptions)
  const assertBranchUnchanged = async () => {
    const currentBranch = await getGitCurrentBranchName(runGit)
    if (!currentBranch || currentBranch !== request.localBranch) {
      throw new UpstreamDeleteRefusal('The checked-out branch changed. Refresh and try again.')
    }
  }
  await assertBranchUnchanged()
  const upstream = await resolveUpstreamToDelete(runGit, request.localBranch)
  // Why: stop if the user left the confirmed branch during resolution.
  await assertBranchUnchanged()
  if (!upstream?.remoteName) {
    throw new Error('This branch has no remote branch to delete.')
  }
  const { remoteName, branchName } = upstream
  // Why: the user confirmed one remote branch, so a changed upstream must not redirect the delete.
  if (![upstream.upstreamName, `${remoteName}/${branchName}`].includes(request.upstreamName)) {
    throw new UpstreamDeleteRefusal('The upstream branch changed. Refresh and try again.')
  }
  const remoteRef = `refs/heads/${branchName}`
  try {
    // Why: the checks below read the fetch URL, so a different push URL could delete elsewhere.
    const fetchUrls = await readRemoteUrls(runGit, remoteName, false)
    const pushUrls = await readRemoteUrls(runGit, remoteName, true)
    // Why: ls-remote reads only the first URL, while a push deletes on every push URL.
    if (pushUrls.length > 1) {
      throw new UpstreamDeleteRefusal(
        `Orca will not delete on ${remoteName}: it pushes to more than one URL.`
      )
    }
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
    if (!remote.branchSha) {
      return { status: 'already-deleted', remoteName, branchName }
    }
    if (!request.baseBranch?.trim()) {
      throw new UpstreamDeleteRefusal('Orca could not verify the review target branch.')
    }
    // Some providers report a short SHA.
    if (request.reviewHeadSha && !remote.branchSha.startsWith(request.reviewHeadSha)) {
      throw new UpstreamDeleteRefusal(
        `Orca will not delete ${remoteName}/${branchName}: it changed after the review.`
      )
    }
    await assertBranchUnchanged()
    // Why: the lease keeps commits that reach the remote after the check above.
    const lease = `--force-with-lease=${remoteRef}:${remote.branchSha}`
    await runWithGitReadCacheInvalidation(() =>
      gitExecFileAsync(['push', lease, remoteName, '--delete', remoteRef], gitOptions)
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
