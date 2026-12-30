import { getBranchAncestorNames } from '../../refs/resolution/branch-namespace-conflict'
import { readRemoteNames } from '../../refs/resolution/branch-conflict-ref-probes'
import { resolveConfiguredRemoteBranchName } from '../../refs/snapshot/branch-ref-snapshot-data'
import {
  isNoUpstreamError,
  stripCredentialsFromMessage
} from '../../../../shared/git/remotes/git-remote-error'
import {
  resolveEffectiveGitUpstream,
  type GitCommandRunner
} from '../../../../shared/git/remotes/git-effective-upstream'
import { errorMessage } from '../../../../shared/errors/error-message'

export type GitExec = GitCommandRunner

type BranchUpstreamProbe =
  | { outcome: 'has-upstream' }
  | { outcome: 'no-upstream' }
  | { outcome: 'probe-failed'; message: string }

/** Auto-renaming a branch with an effective upstream can strand its remote branch and open review. */
export async function probeBranchUpstream(exec: GitExec): Promise<BranchUpstreamProbe> {
  try {
    const upstream = await resolveEffectiveGitUpstream(exec)
    return { outcome: upstream !== null ? 'has-upstream' : 'no-upstream' }
  } catch (error) {
    if (isNoUpstreamError(error)) {
      return { outcome: 'no-upstream' }
    }
    // Probe failures prove neither presence nor absence; keep renaming retryable and scrub UI diagnostics.
    return {
      outcome: 'probe-failed',
      message: stripCredentialsFromMessage(errorMessage(error))
    }
  }
}

function sharedPrefix(a: string, b: string): string {
  const limit = Math.min(a.length, b.length)
  let index = 0
  while (index < limit && a[index] === b[index]) {
    index += 1
  }
  return a.slice(0, index)
}

/** 'publishable' also counts fetched remote branches as taken, or the first push would collide. */
type TakenNameScope = 'local' | 'publishable'

async function listTakenBranchNames(
  exec: GitExec,
  prefix: string,
  caseInsensitive: boolean,
  scope: TakenNameScope
): Promise<string[]> {
  const remoteNames = scope === 'publishable' ? await readRemoteNames(exec, {}) : []
  if (!remoteNames) {
    throw new Error('Could not list the remotes to check for taken branch names')
  }
  const canFilter = prefix !== '' && !/[*?[\]\\]/.test(prefix)
  const matching = (root: string): string[] => [
    `${root}${prefix}*`,
    `${root}${prefix}*/**`,
    // A branch "team" blocks "team/fix". Include it and any taken "team-fix" alternatives.
    ...getBranchAncestorNames(prefix).flatMap((parent) => [
      `${root}${parent}*`,
      `${root}${parent}-*/**`
    ])
  ]
  const remotePatterns = canFilter ? matching('refs/remotes/**/') : ['refs/remotes/']
  const { stdout } = await exec([
    'for-each-ref',
    '--format=%(refname)',
    ...(caseInsensitive ? ['--ignore-case'] : []),
    ...(canFilter && !caseInsensitive ? matching('refs/heads/') : ['refs/heads/']),
    ...(remoteNames.length > 0 ? remotePatterns : [])
  ])
  return stdout.split(/\r?\n/).flatMap((line) => {
    const ref = line.trim()
    const name = ref.startsWith('refs/heads/')
      ? ref.slice('refs/heads/'.length)
      : resolveConfiguredRemoteBranchName(ref, remoteNames)
    return name ? [name] : []
  })
}

/**
 * Apply compute to suffixed leaves (-2, -3, …) until free in every repo, excluding currentBranch.
 * An unreadable companion never blocks the name; an unreadable `exec` throws when 'publishable'.
 */
export async function resolveUniqueBranchName(
  exec: GitExec,
  companionExecs: readonly GitExec[],
  leaf: string,
  compute: (leaf: string) => string,
  currentBranch: string,
  scope: TakenNameScope = 'local',
  maxAttempts = 100
): Promise<string | null> {
  const first = compute(leaf)
  if (first === currentBranch) {
    return first
  }
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32'
  const normalize = (name: string): string => (caseInsensitive ? name.toLowerCase() : name)
  const second = compute(`${leaf}-2`)
  const prefix = sharedPrefix(first, second)
  const listTaken = (repoExec: GitExec): Promise<string[]> =>
    listTakenBranchNames(repoExec, prefix, caseInsensitive, scope)
  const listTakenIfReadable = (repoExec: GitExec): Promise<string[]> =>
    listTaken(repoExec).catch(() => [])
  const taken = await Promise.all([
    scope === 'local' ? listTakenIfReadable(exec) : listTaken(exec),
    ...companionExecs.map(listTakenIfReadable)
  ])
  const branches = new Set(taken.flat().map(normalize))
  const folders = new Set([...branches].flatMap(getBranchAncestorNames))
  for (let suffix = 1; suffix <= maxAttempts; suffix += 1) {
    const requested = suffix === 1 ? first : compute(`${leaf}-${suffix}`)
    const candidate = requested
      .split('/')
      .reduce((parent, part) =>
        branches.has(normalize(parent)) ? `${parent}-${part}` : `${parent}/${part}`
      )
    const key = normalize(candidate)
    if (candidate === currentBranch || (!branches.has(key) && !folders.has(key))) {
      return candidate
    }
  }
  return null
}
