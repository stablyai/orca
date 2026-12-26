import type { GitUpstreamStatus } from '../../shared/git/status/git-status-types'
import { isRemoteDefaultBranch } from '../../shared/git/remotes/git-configured-branch-target'
import { splitRemoteBranchNameByKnownRemote } from '../../shared/git/remotes/git-effective-upstream'
import { deriveOriginStandInRemoteName } from '../../shared/git/remotes/git-remote-identity'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from './hosted-review-git-options'

/** The server's name for a branch pushed before `git branch -m`, which renames it only locally. */
export async function renamedReviewHead(
  repoPath: string,
  branch: string,
  { upstreamName }: GitUpstreamStatus,
  options: HostedReviewExecutionOptions
): Promise<string | undefined> {
  const run = (args: string[]): Promise<{ stdout: string }> =>
    gitExecFileAsync(args, { cwd: repoPath, ...getHostedReviewLocalGitOptions(options) })
  const pushed = upstreamName ? await splitRemoteBranchNameByKnownRemote(run, upstreamName) : null
  if (!pushed || pushed.branchName === branch) {
    return undefined
  }
  const { remoteName, branchName } = pushed
  // Only the reflog tells a renamed branch from one started on top of somebody else's branch.
  const rename = `Branch: renamed refs/heads/${branchName} to refs/heads/`
  const [renames, remotes, isDefaultBranch] = await Promise.all([
    run(['log', '-g', '-n1', '-F', `--grep-reflog=${rename}`, `refs/heads/${branch}`, '--']),
    run(['remote', '-v']),
    isRemoteDefaultBranch(run, remoteName, branchName)
  ])
  const reviewRemote = deriveOriginStandInRemoteName(remotes.stdout) ?? 'origin'
  return renames.stdout.trim() && remoteName === reviewRemote && !isDefaultBranch
    ? branchName
    : undefined
}
