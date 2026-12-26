import {
  getGitConfigValue,
  isRemoteDefaultBranch
} from '#shared/git/remotes/git-configured-branch-target'
import type { GitCommandRunner } from '#shared/git/remotes/git-effective-upstream'
import { gitRefTargetsBranchOnRemote } from '#shared/git/remotes/git-remote-branch-name'

const CREATION = 'branch: Created from '
/** A creation source that does not name the branch it came from. */
const COMMIT_START = /^(FETCH_HEAD|[0-9a-f]{4,64})$/i

type BranchUpstream = { remoteName: string | null; branchName: string }

async function localBranchExists(runGit: GitCommandRunner, branchName: string): Promise<boolean> {
  const ref = `refs/heads/${branchName}`
  // for-each-ref keeps names apart that differ only in case, also on macOS and Windows.
  const { stdout } = await runGit(['for-each-ref', '--count=1', '--format=%(refname)', '--', ref])
  return stdout.trim() === ref
}

/**
 * The remote tip of the old name, or null if Git is configured to push the branch elsewhere, or another
 * local branch has the old name or tracks its upstream, as a backup of the branch does.
 */
export async function readSoleFormerBranchTip(
  runGit: GitCommandRunner,
  branchName: string,
  formerName: string
): Promise<string | null> {
  const formerRef = `refs/heads/${formerName}`
  const upstreamRef = `refs/remotes/origin/${formerName}`
  const [{ stdout }, pushRefspec] = await Promise.all([
    runGit([
      'for-each-ref',
      '--format=%(refname) %(upstream) %(push:remotename) %(push:remoteref) %(objectname)',
      'refs/heads/',
      upstreamRef
    ]),
    getGitConfigValue(runGit, 'remote.origin.push')
  ])
  const rows = stdout.split(/\r?\n/).map((line) => line.split(' '))
  const claims = rows.filter(([ref, upstream]) => ref === formerRef || upstream === upstreamRef)
  const [ref, , pushRemote, pushRef] = claims[0] ?? []
  if (
    claims.length !== 1 ||
    ref !== `refs/heads/${branchName}` ||
    pushRemote !== 'origin' ||
    // Git names no destination for a refspec that starts at HEAD or at a short branch name.
    ((pushRef || pushRefspec) && pushRef !== formerRef)
  ) {
    return null
  }
  return rows.find(([name]) => name === upstreamRef)?.at(-1) ?? null
}

/** The oldest matching reflog entry of a branch renamed from `formerName`, or null if it was not. */
async function readOldestEntryIfRenamed(
  runGit: GitCommandRunner,
  branchName: string,
  formerName: string
): Promise<string | null> {
  // Only the reflog tells a renamed branch from one started on top of somebody else's branch.
  const rename = `Branch: renamed refs/heads/${formerName} to refs/heads/`
  const { stdout } = await runGit([
    'log',
    '-g',
    '--no-show-signature',
    '--format=%gs',
    '-F',
    `--grep-reflog=${rename}`,
    '--grep-reflog=Branch: copied refs/heads/',
    `--grep-reflog=${CREATION}`,
    `refs/heads/${branchName}`,
    '--'
  ])
  const entries = stdout.trim().split(/\r?\n/)
  // `git branch -c` copies the reflog too, so renames older than a copy belong to the source branch.
  const newestMove = entries.find((entry) => entry.startsWith('Branch: '))
  return newestMove?.startsWith(rename) ? (entries.at(-1) ?? null) : null
}

/** Whether a branch tracks its own old name, which `git branch -m` leaves behind on the remote. */
export async function tracksFormerBranchName(
  runGit: GitCommandRunner,
  branchName: string,
  { remoteName, branchName: upstreamBranch }: BranchUpstream
): Promise<boolean> {
  if (!remoteName || upstreamBranch === branchName) {
    return false
  }
  try {
    return (
      (await readOldestEntryIfRenamed(runGit, branchName, upstreamBranch)) !== null &&
      !(await localBranchExists(runGit, upstreamBranch)) &&
      !(await isRemoteDefaultBranch(runGit, remoteName, upstreamBranch))
    )
  } catch {
    return false
  }
}

/** The remote tip of a branch's old name if it may push there: it was created here and no other branch uses that name. */
export async function readOwnedFormerBranchTip(
  runGit: GitCommandRunner,
  branchName: string,
  { remoteName, branchName: upstreamBranch }: BranchUpstream
): Promise<string | null> {
  // The git status poll checks only origin, so any other remote would get two different answers.
  if (remoteName !== 'origin' || upstreamBranch === branchName) {
    return null
  }
  try {
    const oldest = await readOldestEntryIfRenamed(runGit, branchName, upstreamBranch)
    if (!oldest?.startsWith(CREATION)) {
      return null
    }
    const source = oldest.slice(CREATION.length).replace(/\^\{commit\}$/, '')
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
      return null
    }
    return (await isRemoteDefaultBranch(runGit, remoteName, upstreamBranch))
      ? null
      : await readSoleFormerBranchTip(runGit, branchName, upstreamBranch)
  } catch {
    return null
  }
}
