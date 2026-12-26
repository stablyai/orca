import { errorMessage } from '#shared/errors/error-message'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitExecFileAsync } from '../../../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../../../git/command-runner/git-environment/git-process-env'
import { SESSION_ARCHIVE_BUNDLE_FILE } from './session-archive-manifest'
import {
  captureWorktree,
  deleteRefs,
  git,
  gitOrNull,
  windowsUnusablePaths,
  type PackedRepo
} from './session-archive-git'

export const MAX_BUNDLE_BYTES = 500 * 1024 * 1024
// Object sizes on disk only estimate a bundle's; this close to the cap the real bundle decides.
const SIZE_ESTIMATE_MARGIN = 0.8
const LS_REMOTE_TIMEOUT_MS = 15_000
const MAX_NAMED_PATHS = 10
const BUNDLE_TOO_LARGE = 'The worktree bundle is larger than the session archive allows.'

/**
 * The commits a bundle leaves out. A move passes the ones its target confirmed it holds (none: the
 * bundle is whole). With `null` nothing was confirmed: the capture's base when it has one, else
 * the closer of HEAD's merge-bases with its live upstream and origin/HEAD, else whatever a remote
 * branch here holds.
 */
export type BundleBasis = readonly string[] | null

async function excludedRevs(cwd: string, repo: PackedRepo, basis: BundleBasis): Promise<string[]> {
  if (basis !== null) {
    return basis.map((sha) => `^${sha}`)
  }
  const cut = repo.base.sha ?? (await upstreamCut(cwd, repo.head))
  return cut ? [`^${cut}`] : ['--not', '--remotes']
}

// Every remote ref may name a fork-only or stale commit a target lacks; the upstream or the remote's default branch is likeliest held.
async function upstreamCut(cwd: string, head: string): Promise<string | null> {
  let cut: { sha: string; ahead: number } | null = null
  for (const ref of [...(await liveUpstream(cwd)), 'origin/HEAD']) {
    const sha = await gitOrNull(cwd, ['merge-base', '--end-of-options', head, ref])
    if (!sha) {
      continue
    }
    // The closest cut bundles least: an old release upstream must not outweigh origin/HEAD.
    const count = await gitOrNull(cwd, ['rev-list', '--count', `${sha}..${head}`])
    const ahead = count === null ? Number.NaN : Number(count)
    if (Number.isFinite(ahead) && (cut === null || ahead < cut.ahead)) {
      cut = { sha, ahead }
    }
  }
  return cut?.sha ?? null
}

// The upstream's tip as its remote has it now: a tracking ref outlives a deleted or rewritten branch.
async function liveUpstream(cwd: string): Promise<string[]> {
  const headRef = await gitOrNull(cwd, ['symbolic-ref', '-q', 'HEAD'])
  const upstream = headRef
    ? await gitOrNull(cwd, [
        'for-each-ref',
        '--format=%(upstream:remotename)%00%(upstream:remoteref)',
        '--end-of-options',
        headRef
      ])
    : null
  const [remote, remoteRef] = (upstream ?? '').split('\0')
  // A '.' remote tracks a local branch a target cannot fetch.
  if (!remote || remote === '.' || !remoteRef) {
    return []
  }
  const listed = await gitExecFileAsync(['ls-remote', '--end-of-options', remote, remoteRef], {
    cwd,
    timeout: LS_REMOTE_TIMEOUT_MS
  }).then(
    ({ stdout }) => String(stdout),
    () => ''
  )
  const tip = listed
    .split('\n')
    .map((line) => line.split('\t'))
    .find(([, ref]) => ref === remoteRef)?.[0]
  // Offline: a partial clone must not lazily fetch a tip it lacks.
  const held =
    tip !== undefined &&
    (await git(cwd, ['cat-file', '-e', `${tip}^{commit}`], offlineGitEnv()).then(
      () => true,
      () => false
    ))
  return held ? [tip] : []
}

function capturedCommits(repo: PackedRepo): string[] {
  return [repo.head, ...(repo.snapshot ? [repo.snapshot] : [])]
}

/**
 * Writes `<staging>/repo.bundle` for a capture: its commits less `basis`, plus its snapshot.
 * Returns the capture with `bundled` settled; none is written when the basis holds them all.
 */
export async function bundleCapture(
  cwd: string,
  staging: string,
  repo: PackedRepo,
  basis: BundleBasis
): Promise<PackedRepo> {
  const excluded = await excludedRevs(cwd, repo, basis)
  if ((await gitOrNull(cwd, ['rev-list', '-1', ...capturedCommits(repo), ...excluded])) === null) {
    return { ...repo, bundled: false }
  }
  const namespace = `refs/orca/session-archive/${randomUUID()}`
  const refs = [`${namespace}/head`, ...(repo.snapshot ? [`${namespace}/snapshot`] : [])]
  try {
    await git(cwd, ['update-ref', `${namespace}/head`, repo.head])
    if (repo.snapshot) {
      await git(cwd, ['update-ref', `${namespace}/snapshot`, repo.snapshot])
    }
    const bundlePath = join(staging, SESSION_ARCHIVE_BUNDLE_FILE)
    await git(cwd, ['bundle', 'create', bundlePath, ...refs, ...excluded])
    if ((await stat(bundlePath)).size > MAX_BUNDLE_BYTES) {
      throw new Error(BUNDLE_TOO_LARGE)
    }
    return { ...repo, bundled: true }
  } finally {
    await deleteRefs(cwd, namespace)
  }
}

/**
 * Sizes the worktree's archive before anything stops, and checks that `targetOs` can check out
 * every path it carries: why the worker cannot move, or null.
 */
export async function whyWorktreeCannotMove(
  cwd: string,
  baseRef: string | null,
  basis: BundleBasis,
  targetOs: string | null
): Promise<string | null> {
  const staging = await mkdtemp(join(tmpdir(), 'orca-archive-check-'))
  try {
    const repo = await captureWorktree(cwd, staging, baseRef)
    if (targetOs === 'win32') {
      const unusable = await windowsUnusablePaths(cwd, repo.snapshot ?? repo.head)
      if (unusable.length > 0) {
        const named = unusable.slice(0, MAX_NAMED_PATHS).map((path) => JSON.stringify(path))
        const more =
          unusable.length > named.length ? ` and ${unusable.length - named.length} more` : ''
        return `its worktree has paths Windows cannot hold, where it would move: ${named.join(', ')}${more}. Rename them and move again`
      }
    }
    const revs = [...capturedCommits(repo), ...(await excludedRevs(cwd, repo, basis))]
    // Git before 2.31 has no --disk-usage; the real bundle sizes it then.
    const usage = await gitOrNull(cwd, ['rev-list', '--objects', '--disk-usage', ...revs])
    const bytes = usage === null ? Number.NaN : Number(usage)
    if (bytes > MAX_BUNDLE_BYTES) {
      return `its worktree could not be archived (${BUNDLE_TOO_LARGE})`
    }
    if (!(bytes <= MAX_BUNDLE_BYTES * SIZE_ESTIMATE_MARGIN)) {
      await bundleCapture(cwd, staging, repo, basis)
    }
    return null
  } catch (error) {
    return `its worktree could not be archived (${errorMessage(error)})`
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
