import type { GitUpstreamStatus } from '../../shared/git/status/git-status-types'
import { splitRemoteBranchNameByKnownRemote } from '#shared/git/remotes/git-effective-upstream'
import { deriveOriginStandInRemoteName } from '#shared/git/remotes/git-remote-identity'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { tracksFormerBranchName } from '../git/source-control/upstream/former-branch-name'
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
  const [isFormerName, remotes] = await Promise.all([
    tracksFormerBranchName(run, branch, pushed),
    run(['remote', '-v'])
  ])
  const reviewRemote = deriveOriginStandInRemoteName(remotes.stdout) ?? 'origin'
  return isFormerName && pushed.remoteName === reviewRemote ? pushed.branchName : undefined
}
