import {
  splitRemoteBranchNameByKnownRemote,
  type GitCommandRunner
} from '../../../../shared/git/remotes/git-effective-upstream'
import { isRemoteDefaultBranch } from '../../../../shared/git/remotes/git-configured-branch-target'

/** Whether a branch tracks its own old name, which `git branch -m` leaves behind on the remote. */
export async function tracksFormerBranchName(
  runGit: GitCommandRunner,
  branchName: string,
  upstreamName: string
): Promise<boolean> {
  const upstream = await splitRemoteBranchNameByKnownRemote(runGit, upstreamName)
  if (!upstream || upstream.branchName === branchName) {
    return false
  }
  // Only the reflog tells a renamed branch from one started on top of somebody else's branch.
  const rename = `Branch: renamed refs/heads/${upstream.branchName} to refs/heads/`
  const { stdout } = await runGit([
    'log',
    '-g',
    '-n1',
    '-F',
    `--grep-reflog=${rename}`,
    `refs/heads/${branchName}`,
    '--'
  ])
  return (
    stdout.trim() !== '' &&
    !(await isRemoteDefaultBranch(runGit, upstream.remoteName, upstream.branchName))
  )
}
