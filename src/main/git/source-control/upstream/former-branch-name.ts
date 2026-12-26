import { isRemoteDefaultBranch } from '#shared/git/remotes/git-configured-branch-target'
import type { GitCommandRunner } from '#shared/git/remotes/git-effective-upstream'

export async function localBranchExists(
  runGit: GitCommandRunner,
  branchName: string
): Promise<boolean> {
  const ref = `refs/heads/${branchName}`
  // for-each-ref keeps names apart that differ only in case, also on macOS and Windows.
  const { stdout } = await runGit(['for-each-ref', '--count=1', '--format=%(refname)', '--', ref])
  return stdout.trim() === ref
}

/** Whether a branch tracks its own old name, which `git branch -m` leaves behind on the remote. */
export async function tracksFormerBranchName(
  runGit: GitCommandRunner,
  branchName: string,
  upstream: { remoteName: string | null; branchName: string }
): Promise<boolean> {
  const { remoteName, branchName: upstreamBranch } = upstream
  if (!remoteName || upstreamBranch === branchName) {
    return false
  }
  // Only the reflog tells a renamed branch from one started on top of somebody else's branch.
  const rename = `Branch: renamed refs/heads/${upstreamBranch} to refs/heads/`
  try {
    // `git branch -c` copies the reflog too, so renames older than a copy belong to the source branch.
    const { stdout } = await runGit([
      'log',
      '-g',
      '-n1',
      '--format=%gs',
      '-F',
      `--grep-reflog=${rename}`,
      '--grep-reflog=Branch: copied refs/heads/',
      `refs/heads/${branchName}`,
      '--'
    ])
    return (
      stdout.includes(rename) &&
      !(await localBranchExists(runGit, upstreamBranch)) &&
      !(await isRemoteDefaultBranch(runGit, remoteName, upstreamBranch))
    )
  } catch {
    return false
  }
}
