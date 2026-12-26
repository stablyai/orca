import {
  getGitConfigValue,
  isRemoteDefaultBranch
} from '#shared/git/remotes/git-configured-branch-target'
import type { GitCommandRunner } from '#shared/git/remotes/git-effective-upstream'
import { gitRefTargetsBranchOnRemote } from '#shared/git/remotes/git-remote-branch-name'

/** A creation source that does not name the branch it came from. */
const COMMIT_START = /^(FETCH_HEAD|[0-9a-f]{4,64})$/i

/** Whether no other local branch has the old name or tracks its upstream, as a backup of the branch does. */
export async function isOnlyBranchForFormerName(
  runGit: GitCommandRunner,
  branchName: string,
  formerName: string
): Promise<boolean> {
  const upstreamRef = `refs/remotes/origin/${formerName}`
  // for-each-ref keeps names apart that differ only in case, also on macOS and Windows.
  const { stdout } = await runGit([
    'for-each-ref',
    '--format=%(refname) %(upstream)',
    'refs/heads/'
  ])
  const claims = stdout
    .split(/\r?\n/)
    .filter(
      (line) => line.startsWith(`refs/heads/${formerName} `) || line.endsWith(` ${upstreamRef}`)
    )
  return claims.length === 1 && claims[0] === `refs/heads/${branchName} ${upstreamRef}`
}

/** Whether a branch tracks its own old name, which `git branch -m` leaves behind on the remote. */
export async function tracksFormerBranchName(
  runGit: GitCommandRunner,
  branchName: string,
  upstream: { remoteName: string | null; branchName: string }
): Promise<boolean> {
  const { remoteName, branchName: upstreamBranch } = upstream
  // The git status poll checks only origin, so any other remote would get two different answers.
  if (remoteName !== 'origin' || upstreamBranch === branchName) {
    return false
  }
  // Only the reflog tells a renamed branch from one started on top of somebody else's branch.
  const rename = `Branch: renamed refs/heads/${upstreamBranch} to refs/heads/`
  const creation = 'branch: Created from '
  try {
    // `git branch -c` copies the reflog too, so renames older than a copy belong to the source branch.
    const { stdout } = await runGit([
      'log',
      '-g',
      '--no-show-signature',
      '--format=%gs',
      '-F',
      `--grep-reflog=${rename}`,
      '--grep-reflog=Branch: copied refs/heads/',
      `--grep-reflog=${creation}`,
      `refs/heads/${branchName}`,
      '--'
    ])
    const entries = stdout.trim().split(/\r?\n/)
    const oldest = entries.at(-1) ?? ''
    if (!entries[0].startsWith(rename) || !oldest.startsWith(creation)) {
      return false
    }
    const source = oldest.slice(creation.length).replace(/\^\{commit\}$/, '')
    // Orca starts branches at a commit id and records the ref it came from as the branch's base.
    const start = COMMIT_START.test(source)
      ? await getGitConfigValue(runGit, `branch.${branchName}.base`)
      : source
    // A branch checked out from the remote may be shared, so its new name does not own the old one.
    if (
      !start ||
      COMMIT_START.test(start) ||
      gitRefTargetsBranchOnRemote(start, remoteName, upstreamBranch)
    ) {
      return false
    }
    return (
      (await isOnlyBranchForFormerName(runGit, branchName, upstreamBranch)) &&
      !(await isRemoteDefaultBranch(runGit, remoteName, upstreamBranch))
    )
  } catch {
    return false
  }
}
