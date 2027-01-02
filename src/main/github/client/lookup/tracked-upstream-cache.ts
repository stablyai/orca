import type { GitReviewBranchSourceResolver } from '#shared/git/remotes/git-review-branch-source'
import { splitRemoteBranchName } from '#shared/git/remotes/git-remote-branch-name'
import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import { readLocalGitConfigSignature } from '../../repositories/local-git-config-signature'
import { readGlobalAndSystemGitConfigSignature } from '../../../git/remotes/effective-git-config-signature'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { predictLocalGitRunsIn } from '../../../git/command-runner/host-routing/git-runs-in'
import { stripWin32LongPathPrefix } from '#shared/file-access/windows-path-access'
export type TrackedUpstreamBranch = {
  remoteName: string
  branchName: string
}

export const TRACKED_UPSTREAM_SNAPSHOT_CACHE_TTL_MS = 30_000
const SIGNED_TTL_MS = 5 * 60_000

// Keyed per worktree route: linked worktrees can differ in effective config (config.worktree, onbranch includes).
const TRACKED_UPSTREAM_SNAPSHOT_CACHE_MAX_ENTRIES = 512

export type TrackedUpstreamSnapshot = {
  expiresAt: number
  gitConfigSignature?: string
  upstreamsByBranchName: Map<string, TrackedUpstreamBranch | null>
  /** Raw upstream and remote name, parsed lazily for the requested branch. */
  rawUpstreamsByBranchName?: Map<string, string>
  reviewSourceResolver?: GitReviewBranchSourceResolver
}

export type TrackedUpstreamSnapshotCacheEntry = TrackedUpstreamSnapshot & {
  /** A superseded probe may only adopt an entry published after it started. */
  publishedSeq: number
}

export type TrackedUpstreamSnapshotProbeResult = TrackedUpstreamSnapshot & {
  cacheable: boolean
  /** False when config or the Git route changed during the probe: its commands may disagree. */
  coherent: boolean
  probeFailed: boolean
}

type TrackedUpstreamSnapshotStore = {
  cache: Map<string, TrackedUpstreamSnapshotCacheEntry>
  inFlight: Map<string, Promise<TrackedUpstreamSnapshotProbeResult>>
  generations: Map<string, symbol>
}

function createTrackedUpstreamSnapshotStore(): TrackedUpstreamSnapshotStore {
  return {
    cache: new Map(),
    inFlight: new Map(),
    generations: new Map()
  }
}

export const trackedUpstreamSnapshotStore = createTrackedUpstreamSnapshotStore()
export const reviewBranchSourceSnapshotStore = createTrackedUpstreamSnapshotStore()

export const trackedUpstreamSnapshotCache = trackedUpstreamSnapshotStore.cache
export const trackedUpstreamSnapshotInFlight = trackedUpstreamSnapshotStore.inFlight
export const trackedUpstreamSnapshotGenerations = trackedUpstreamSnapshotStore.generations

let trackedUpstreamSnapshotPublishSeq = 0

export function currentTrackedUpstreamSnapshotPublishSeq(): number {
  return trackedUpstreamSnapshotPublishSeq
}

export function publishTrackedUpstreamSnapshot(
  cacheKey: string,
  entry: Omit<TrackedUpstreamSnapshotCacheEntry, 'publishedSeq'>,
  store: TrackedUpstreamSnapshotStore = trackedUpstreamSnapshotStore
): void {
  // Re-insert so Map order is publication order, which the FIFO bound below relies on.
  store.cache.delete(cacheKey)
  store.cache.set(cacheKey, {
    ...entry,
    publishedSeq: ++trackedUpstreamSnapshotPublishSeq
  })
  pruneTrackedUpstreamSnapshotCache(Date.now(), store.cache)
}

/** Drop only the entry the caller judged stale; another probe may have replaced it meanwhile. */
export function deleteTrackedUpstreamSnapshot(
  cacheKey: string,
  entry: TrackedUpstreamSnapshotCacheEntry,
  store: TrackedUpstreamSnapshotStore = trackedUpstreamSnapshotStore
): void {
  if (store.cache.get(cacheKey) === entry) {
    store.cache.delete(cacheKey)
  }
}

export function beginTrackedUpstreamSnapshotProbe(
  cacheKey: string,
  store: TrackedUpstreamSnapshotStore = trackedUpstreamSnapshotStore
): symbol {
  const generation = Symbol()
  store.generations.set(cacheKey, generation)
  return generation
}

export function finishTrackedUpstreamSnapshotProbe(
  cacheKey: string,
  generation: symbol,
  store: TrackedUpstreamSnapshotStore = trackedUpstreamSnapshotStore
): void {
  // Generation guards matter only for active probes; completed keys must not leak identities.
  if (store.generations.get(cacheKey) === generation) {
    store.generations.delete(cacheKey)
  }
}

function pruneTrackedUpstreamSnapshotCache(
  now: number,
  cache: Map<string, TrackedUpstreamSnapshotCacheEntry>
): void {
  for (const [cacheKey, cached] of cache) {
    if (cached.expiresAt <= now) {
      cache.delete(cacheKey)
    }
  }
  // Workspace/runtime churn can exceed a memory budget before any TTL expires.
  while (cache.size > TRACKED_UPSTREAM_SNAPSHOT_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    cache.delete(oldestKey)
  }
}

export function parseTrackedUpstreamBranch(
  upstreamRef: string,
  remoteName?: string
): TrackedUpstreamBranch | null {
  const trimmed = upstreamRef.trim()
  // Custom fetch refspecs can map a remote outside refs/remotes/<remote>/; fall back to the first-slash split.
  if (remoteName && trimmed.startsWith(`${remoteName}/`)) {
    return { remoteName, branchName: trimmed.slice(remoteName.length + 1) }
  }
  return splitRemoteBranchName(trimmed)
}

export function shouldRetryTrackedUpstreamBranch(
  upstreamBranch: TrackedUpstreamBranch,
  branchName: string,
  upstreamHeadRepo: OwnerRepo,
  headRepo: OwnerRepo | null
): boolean {
  if (upstreamBranch.branchName !== branchName) {
    return true
  }
  if (!headRepo) {
    return true
  }
  return githubRepoIdentityKey(upstreamHeadRepo) !== githubRepoIdentityKey(headRepo)
}

export function canUseCachedTrackedUpstreamBranch(
  cached: TrackedUpstreamSnapshot,
  branchName: string
): boolean {
  return (
    cached.rawUpstreamsByBranchName?.has(branchName) === true ||
    cached.upstreamsByBranchName.has(branchName)
  )
}

export type TrackedUpstreamRoute = {
  cacheKey: string
  /** `ssh:<id>`, `host` or `wsl:<distro>`: the Git that runs this worktree's commands. */
  runsIn: string
  /** Host filesystem signatures describe only host Git on a host path; UNC and WSL rely on TTL. */
  signed: boolean
}

/** Effective config is per worktree and per Git runtime, so both name the entry. */
export function getTrackedUpstreamRoute(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: { wslDistro?: string } = {}
): TrackedUpstreamRoute {
  const runsIn = connectionId
    ? `ssh:${connectionId}`
    : predictLocalGitRunsIn(repoPath, localGitOptions.wslDistro)
  const unc = process.platform === 'win32' && /^[\\/]{2}/.test(stripWin32LongPathPrefix(repoPath))
  return {
    cacheKey: [runsIn, repoPath].join('\0'),
    runsIn,
    signed: runsIn === 'host' && !unc
  }
}

export async function readTrackedUpstreamConfigSignature(
  repoPath: string,
  route: TrackedUpstreamRoute
): Promise<{ signature: string; ttlMs: number } | undefined> {
  const localSig = route.signed
    ? await readLocalGitConfigSignature({ repoPath, connectionId: null })
    : undefined
  if (localSig === undefined) {
    return undefined
  }
  const globalSig = await readGlobalAndSystemGitConfigSignature(repoPath)
  return globalSig === undefined
    ? { signature: localSig, ttlMs: TRACKED_UPSTREAM_SNAPSHOT_CACHE_TTL_MS }
    : { signature: `${localSig}\0\0${globalSig}`, ttlMs: SIGNED_TTL_MS }
}

/** Signatures cover the caller's own common config, config.worktree, includes and onbranch HEAD. */
export async function doesTrackedUpstreamCacheConfigSignatureMatch(
  cached: Pick<TrackedUpstreamSnapshotCacheEntry, 'gitConfigSignature'>,
  repoPath: string,
  route: TrackedUpstreamRoute,
  allowUnsignedHit = false
): Promise<boolean> {
  if (!route.signed) {
    return true
  }
  if (!cached.gitConfigSignature) {
    return allowUnsignedHit
  }
  return (
    (await readTrackedUpstreamConfigSignature(repoPath, route))?.signature ===
    cached.gitConfigSignature
  )
}

export function parseRawTrackedUpstreamBranches(stdout: string): Map<string, string> {
  const rawByBranchName = new Map<string, string>()
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) {
      continue
    }
    const sep = line.indexOf('\0')
    const rawBranch = sep === -1 ? line : line.slice(0, sep)
    const localBranchName = rawBranch.startsWith('refs/heads/')
      ? rawBranch.slice('refs/heads/'.length)
      : rawBranch
    if (!localBranchName) {
      continue
    }
    rawByBranchName.set(localBranchName, sep === -1 ? '' : line.slice(sep + 1))
  }
  return rawByBranchName
}
