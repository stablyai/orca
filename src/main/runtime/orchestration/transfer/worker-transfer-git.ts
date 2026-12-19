import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { captureWorktree } from '../workers/session-archive/session-archive-git'

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await gitExecFileAsync(args, { cwd })
  return String(stdout).trim()
}

async function gitOrNull(cwd: string, args: string[]): Promise<string | null> {
  try {
    const out = await git(cwd, args)
    return out === '' ? null : out
  } catch {
    return null
  }
}

// Refs a worker's branch is usually cut from; their merge-bases are what a target likely has.
const BASE_REFS = ['@{upstream}', 'origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']

const FETCH_TIMEOUT_MS = 45_000

/**
 * Commits the target may already have, newest first: the last share's tip (when still behind
 * HEAD), HEAD itself, HEAD's merge-bases with the worker's base and the usual base branches, then
 * the commits HEAD's own work sits on that a remote branch here holds. The target answers which
 * it has, so the bundle carries only what it lacks.
 */
export async function shareBases(
  repo: string,
  since: string | null,
  baseRef: string | null = null
): Promise<string[]> {
  const head = await git(repo, ['rev-parse', '--verify', 'HEAD^{commit}'])
  const found: string[] = []
  if (since && (await isAncestor(repo, since, head))) {
    found.push(since)
  }
  found.push(head)
  for (const ref of [...(baseRef ? [baseRef] : []), ...BASE_REFS]) {
    const base = await gitOrNull(repo, ['merge-base', '--end-of-options', head, ref])
    if (base) {
      found.push(base)
    }
  }
  // `-<sha>` lines: where the commits on no remote-tracking branch meet those on one.
  const walked = await gitOrNull(repo, ['rev-list', '--boundary', head, '--not', '--remotes'])
  for (const line of (walked ?? '').split('\n')) {
    if (line.startsWith('-')) {
      found.push(line.slice(1))
    }
  }
  return [...new Set(found)]
}

async function isAncestor(repo: string, commit: string, of: string): Promise<boolean> {
  return gitExecFileAsync(['merge-base', '--is-ancestor', '--end-of-options', commit, of], {
    cwd: repo
  }).then(
    () => true,
    () => false
  )
}

/** The commits of `candidates` this repository holds; with `fetch`, after fetching any it lacks. */
export async function heldCommits(
  repo: string,
  candidates: readonly string[],
  options: { fetch?: boolean } = {}
): Promise<string[]> {
  const held = await presentCommits(repo, candidates)
  if (!options.fetch || held.length === candidates.length) {
    return held
  }
  await gitExecFileAsync(['fetch', '--quiet', '--all', '--no-tags'], {
    cwd: repo,
    timeout: FETCH_TIMEOUT_MS
  }).catch(() => undefined)
  return presentCommits(repo, candidates)
}

async function presentCommits(repo: string, candidates: readonly string[]): Promise<string[]> {
  const held: string[] = []
  for (const commit of candidates) {
    const ok = await gitExecFileAsync(['cat-file', '-e', `${commit}^{commit}`], { cwd: repo }).then(
      () => true,
      () => false
    )
    if (ok) {
      held.push(commit)
    }
  }
  return held
}

export type PackedCommits = {
  tip: string
  head: string
  /** The snapshot commit of the uncommitted work, on top of HEAD; null when none was asked or found. */
  snapshot: string | null
  commitCount: number
  excluded: string[]
}

/** The bundle's one ref, which the target fetches from. */
export function bundleRef(transferId: string): string {
  return `refs/orca/transfer/${transferId}`
}

/**
 * Writes `<dir>/share.bundle`: the commits from `basis` to HEAD and, with `includeUncommitted`, a
 * snapshot commit of the uncommitted and untracked work (made in a private index, less secrets and
 * very large files). With `resend`, a tip the target holds is sent again (with its commits since
 * the next base it holds), so the bundle always names it. The worker's branch, index and files are never touched; the temporary ref the
 * bundle needs is removed again.
 */
export async function packCommits(
  repo: string,
  dir: string,
  transferId: string,
  options: { basis: readonly string[]; includeUncommitted: boolean; resend: boolean }
): Promise<PackedCommits & { file: string }> {
  const staging = join(dir, 'capture')
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const head = await git(repo, ['rev-parse', '--verify', 'HEAD^{commit}'])
  const captured = options.includeUncommitted ? await captureWorktree(repo, staging, null) : null
  const snapshot = captured?.snapshot ?? null
  const tip = snapshot ?? head
  // The target has the tip already: nothing to share, unless it is wanted again (a new review).
  if (options.basis.includes(tip) && !options.resend) {
    throw new NothingToShareError()
  }
  const basis = options.basis.filter((commit) => commit !== tip)
  const exclude = basis.length > 0 ? ['--not', ...basis] : []
  const commitCount = Number(await git(repo, ['rev-list', '--count', tip, ...exclude]))
  if (!Number.isFinite(commitCount) || commitCount === 0) {
    throw new NothingToShareError()
  }
  const ref = bundleRef(transferId)
  const file = join(dir, 'share.bundle')
  await git(repo, ['update-ref', ref, tip])
  try {
    await git(repo, ['bundle', 'create', file, ref, ...basis.map((commit) => `^${commit}`)])
  } finally {
    await gitOrNull(repo, ['update-ref', '-d', ref])
  }
  return { tip, head, snapshot, commitCount, excluded: captured?.excluded ?? [], file }
}

export class NothingToShareError extends Error {
  constructor() {
    super('Nothing new to share: the target already has every commit of this worker.')
  }
}

/** This host's own repository for shares that land on no worker (a host target, a review). */
export async function transferStoreRepo(root: string): Promise<string> {
  const repo = join(root, 'store.git')
  const exists = await stat(join(repo, 'HEAD')).then(
    () => true,
    () => false
  )
  if (!exists) {
    await mkdir(repo, { recursive: true, mode: 0o700 })
    await git(repo, ['init', '--bare', '--quiet'])
  }
  return repo
}

/** Fetches the bundle's commits onto `ref` in `repo`; the bundle must name exactly `tip`. */
export async function fetchBundle(
  repo: string,
  file: string,
  transferId: string,
  ref: string,
  tip: string
): Promise<void> {
  await git(repo, ['bundle', 'verify', '--quiet', file])
  const heads = await git(repo, ['bundle', 'list-heads', file])
  const named = heads.split('\n').map((line) => line.trim().split(/\s+/))
  const source = bundleRef(transferId)
  if (named.length !== 1 || named[0][0] !== tip || named[0][1] !== source) {
    throw new Error('The bundle does not carry the commit it was declared with.')
  }
  await git(repo, ['fetch', '--quiet', '--no-tags', file, `+${source}:${ref}`])
  const landed = await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])
  if (landed !== tip) {
    throw new Error('The shared ref does not point at the declared commit.')
  }
}

/** A detached clone of `repo` at `tip` with no remote, sharing its objects (as a reviewer's
 *  snapshot is): commits made there land only in the clone. */
export async function cloneForReview(repo: string, path: string, tip: string): Promise<void> {
  await git(join(path, '..'), ['clone', '--shared', '--no-checkout', '--quiet', '--', repo, path])
  await git(path, ['checkout', '--quiet', '--detach', tip])
  await git(path, ['remote', 'remove', 'origin'])
}
