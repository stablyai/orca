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

export type BranchUpstreamProbe =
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

async function listLocalBranchNames(exec: GitExec, patterns: string[]): Promise<Set<string>> {
  try {
    const { stdout } = await exec(['for-each-ref', '--format=%(refname)', ...patterns])
    return new Set(
      stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('refs/heads/'))
        .map((line) => line.slice('refs/heads/'.length))
        .filter(Boolean)
    )
  } catch {
    return new Set()
  }
}

/** Apply compute to suffixed leaves (-2, -3, …) until free in every repo, excluding currentBranch. */
export async function resolveUniqueBranchName(
  execs: readonly GitExec[],
  leaf: string,
  compute: (leaf: string) => string,
  currentBranch: string,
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
  // A parent ref blocks every suffix. A child ref blocks only its own candidate.
  const parent = normalize(first.slice(0, first.lastIndexOf('/') + 1))
  // Git's single star stops at a slash, so a flat candidate needs a second glob for descendants.
  const patterns =
    !parent && !caseInsensitive && prefix && !/[*?[\]\\]/.test(prefix)
      ? [`refs/heads/${prefix}*`, `refs/heads/${prefix}*/**`]
      : ['refs/heads/']
  const existing = new Set<string>()
  for (const names of await Promise.all(
    execs.map((exec) => listLocalBranchNames(exec, patterns))
  )) {
    for (const name of names) {
      const key = normalize(name)
      if (name !== currentBranch && parent.startsWith(`${key}/`)) {
        return null
      }
      if (name !== currentBranch && key.startsWith(parent)) {
        const child = key.indexOf('/', parent.length)
        if (child !== -1) {
          existing.add(key.slice(0, child))
        }
      }
      existing.add(key)
    }
  }
  if (!existing.has(normalize(first))) {
    return first
  }
  for (let suffix = 2; suffix <= maxAttempts; suffix += 1) {
    const candidate = compute(`${leaf}-${suffix}`)
    if (candidate === currentBranch || !existing.has(normalize(candidate))) {
      return candidate
    }
  }
  return null
}

export async function renameCurrentBranch(exec: GitExec, newBranch: string): Promise<void> {
  await exec(['branch', '-m', '--', newBranch])
}
