import { readGitConfigSnapshot } from '../../../shared/git/commands/git-config-snapshot-runner'
import {
  deriveGitRemoteIdentity,
  type GitRemoteIdentity
} from '../../../shared/git/remotes/git-remote-identity'
import type { GitExec } from '../../../shared/git/refs/git-default-base-ref'
import { exactForEachRefPattern } from '../../../shared/worktree/base-refs/base-ref'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'

export type CleanupBase = { recorded: string; upstream: string | null }

export async function resolveCommitOid(git: GitExec, ref: string): Promise<string | null> {
  if (ref.startsWith('-')) {
    return null
  }
  try {
    return (
      (await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).stdout.trim() || null
    )
  } catch {
    return null
  }
}

// Verify both tips in one Git call to offset the extra ancestry check.
export async function readMatchingCleanupTip(git: GitExec, branch: string): Promise<string | null> {
  try {
    const { stdout } = await git([
      '--no-replace-objects',
      'rev-parse',
      '--revs-only',
      '--end-of-options',
      'HEAD^{commit}',
      `refs/heads/${branch}^{commit}`
    ])
    const [tip, listed, ...extra] = stdout.trim().split(/\s+/)
    return tip && tip === listed && !extra.length && isFullGitObjectId(tip) ? tip : null
  } catch {
    return null
  }
}

export async function compareCleanupBase(
  git: GitExec,
  base: CleanupBase,
  headOid: string,
  isBranchAtHead: () => Promise<boolean>
): Promise<{ target: string; aheadOfDefault: number }> {
  let target = base.recorded
  if (base.upstream && target !== headOid) {
    const { stdout } = await git([
      '--no-replace-objects',
      'rev-list',
      '--count',
      '--left-right',
      `${target}...${headOid}`
    ])
    const counts = /^(\d+)\s+(\d+)$/.exec(stdout.trim())
    if (!counts) {
      throw new Error('Git returned invalid workspace cleanup counts.')
    }
    const [, behind, ahead] = counts
    // A strict ancestor of HEAD cannot prove a squash or rebase. Keep the recorded proof on divergence.
    if (behind !== '0' || ahead === '0' || !(await isBranchAtHead())) {
      return { target, aheadOfDefault: Number(ahead) }
    }
    target = base.upstream
  }
  const count = ['rev-list', '--count', `${target}..${headOid}`]
  const aheadOfDefault = Number.parseInt(
    (await git(base.upstream ? ['--no-replace-objects', ...count] : count)).stdout.trim(),
    10
  )
  return { target, aheadOfDefault }
}

export function createTrackedCleanupDefault(
  git: GitExec,
  project: GitRemoteIdentity | null | undefined,
  readDefault: () => Promise<string | null>
): (branch: string, oid: string) => Promise<string | null> {
  let tracked: Promise<string | null> | undefined
  return async (branch, oid) => {
    if (
      !project?.remoteName ||
      project.remoteName === 'origin' ||
      (branch !== 'main' && branch !== 'master') ||
      (await readDefault()) !== branch
    ) {
      return null
    }
    return (tracked ??= readTrackedCleanupDefault(git, branch, oid, project))
  }
}

async function tracksProjectDefault(
  git: GitExec,
  branch: string,
  project: GitRemoteIdentity
): Promise<boolean> {
  // Git's upstream fields report only the first merge target, including for octopus pulls.
  const config = await readGitConfigSnapshot(git)
  const targets = config.get(`branch.${branch}.merge`)
  const remotes = config.get(`branch.${branch}.remote`)
  if (
    targets?.length !== 1 ||
    targets[0] !== `refs/heads/${branch}` ||
    remotes?.length !== 1 ||
    remotes[0] !== project.remoteName ||
    config.get(`remote.${project.remoteName}.url`)?.length !== 1
  ) {
    return false
  }
  // A reused remote name can point at a fork before the catalog refreshes.
  const current = deriveGitRemoteIdentity((await git(['remote', '-v'])).stdout)
  return (
    current?.remoteName === project.remoteName &&
    current.canonicalKey === project.canonicalKey &&
    current.remoteUrl === project.remoteUrl
  )
}

/** Only follow the local default's own upstream. A mirror's HEAD can contain unmerged work. */
async function readTrackedCleanupDefault(
  git: GitExec,
  branch: string,
  localOid: string,
  project: GitRemoteIdentity
): Promise<string | null> {
  const remote = project.remoteName
  const local = `refs/heads/${branch}`
  const upstream = `refs/remotes/${remote}/${branch}`
  const head = `refs/remotes/${remote}/HEAD`
  try {
    const { stdout } = await git([
      '--no-replace-objects',
      'for-each-ref',
      '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(symref)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',
      '--',
      ...[local, upstream, head].map(exactForEachRefPattern)
    ])
    let isDefault = false
    let tracks = false
    let oid: string | null = null
    for (const line of stdout.split(/\r?\n/)) {
      const [ref, tip, type, symref, tracking, name, source] = line.split('\0')
      if (ref === head) {
        isDefault = symref === upstream
      }
      if (symref || type !== 'commit') {
        continue
      }
      if (ref === local) {
        tracks = tip === localOid && tracking === upstream && name === remote && source === local
      } else if (ref === upstream && tip && isFullGitObjectId(tip)) {
        oid = tip
      }
    }
    if (!isDefault || !tracks || !oid || oid === localOid) {
      return null
    }
    await git(['--no-replace-objects', 'merge-base', '--is-ancestor', localOid, oid])
    return (await tracksProjectDefault(git, branch, project)) ? oid : null
  } catch {
    return null
  }
}
