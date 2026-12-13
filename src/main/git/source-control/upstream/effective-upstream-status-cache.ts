import * as path from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { findEnclosingGitDir } from '../resolve-git-dir'
import { resolvedUpstreamNameCache } from './resolved-upstream-name-cache'

const EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_TTL_MS = 5 * 60_000
export const MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES = 512

type EffectiveUpstreamStatusCacheEntry = {
  expiresAt: number
  status: GitUpstreamStatus
}

const effectiveUpstreamStatusCache = new Map<string, EffectiveUpstreamStatusCacheEntry>()
export const effectiveUpstreamStatusInFlight = new Map<string, Promise<GitUpstreamStatus>>()
const effectiveUpstreamStatusRepoKeys = new Map<string, string | null>()
const repoWriteGeneration = new Map<string, number>()

export const effectiveUpstreamStatusWriteGeneration = new Map<string, number>()
let writeGenerationSequence = 0
let evictedWriteGeneration = 0

const repoKeyLookups = new BoundedMap<string, Promise<string | null>>({
  maxEntries: MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES
})

function getRepoKeyMemoKey(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): string {
  return `${options.wslDistro ?? 'host'}\0${worktreePath}`
}

// A worktree's common dir is fixed for its lifetime; resolve it once, not on every status poll.
export function resolveEffectiveUpstreamRepoKey(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<string | null> {
  const memoKey = getRepoKeyMemoKey(worktreePath, options)
  const memoized = repoKeyLookups.get(memoKey)
  if (memoized) {
    return memoized
  }
  const dropLookup = (): void => {
    if (repoKeyLookups.peek(memoKey) === lookup) {
      repoKeyLookups.delete(memoKey)
    }
  }
  const lookup = findEnclosingGitDir(worktreePath, options).then(
    (enclosing) => {
      if (!enclosing) {
        // Failures are not remembered so a repaired checkout is seen on the next read.
        dropLookup()
        return null
      }
      const normalizedCommonDir =
        process.platform === 'win32'
          ? path.resolve(enclosing.commonDir).toLowerCase()
          : path.resolve(enclosing.commonDir)
      return `${options.wslDistro ?? 'host'}\0${normalizedCommonDir}`
    },
    (error: unknown) => {
      dropLookup()
      throw error
    }
  )
  repoKeyLookups.set(memoKey, lookup)
  return lookup
}

export function registerEffectiveUpstreamStatusRepoKey(
  cacheKey: string,
  repoKey: string | null
): void {
  effectiveUpstreamStatusRepoKeys.set(cacheKey, repoKey)
}

function pruneOrphanedRepoKey(cacheKey: string): void {
  if (
    !effectiveUpstreamStatusCache.has(cacheKey) &&
    !effectiveUpstreamStatusInFlight.has(cacheKey) &&
    !resolvedUpstreamNameCache.has(cacheKey)
  ) {
    effectiveUpstreamStatusRepoKeys.delete(cacheKey)
  }
}

export function getEffectiveUpstreamStatusWriteGeneration(
  cacheKey: string,
  repoKey?: string | null
): number {
  const effectiveRepoKey =
    repoKey !== undefined ? repoKey : effectiveUpstreamStatusRepoKeys.get(cacheKey)
  const keyGen = effectiveUpstreamStatusWriteGeneration.get(cacheKey) ?? evictedWriteGeneration
  const repoGen = effectiveRepoKey ? (repoWriteGeneration.get(effectiveRepoKey) ?? 0) : 0
  return Math.max(keyGen, repoGen)
}

export function getEffectiveUpstreamStatusCacheKey(
  worktreePath: string,
  branchName: string,
  liveUpstreamName: string | undefined,
  goneUpstreamName: string | undefined,
  options: GitRuntimeOptions = {}
): string {
  // Gone and live upstreams of one name key apart, so a ref fetched back never reads the gone answer.
  return [
    worktreePath,
    options.wslDistro ?? 'host',
    branchName,
    liveUpstreamName ?? '',
    goneUpstreamName ?? ''
  ].join('\0')
}

export function clearEffectiveUpstreamStatusCaches(): void {
  effectiveUpstreamStatusCache.clear()
  effectiveUpstreamStatusInFlight.clear()
  effectiveUpstreamStatusRepoKeys.clear()
  repoKeyLookups.clear()
  // A branch tracking origin/main may now have origin/<branch>; re-resolve instead of revalidating the old name.
  resolvedUpstreamNameCache.clear()
  // Probes begun before this point carry an older generation and must not write their stale answer back.
  effectiveUpstreamStatusWriteGeneration.clear()
  repoWriteGeneration.clear()
  evictedWriteGeneration = ++writeGenerationSequence
}

export async function clearEffectiveUpstreamStatusCachesForWorktree(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<void> {
  // Re-resolve on Pull/Fetch so a worktree path reused for another repository invalidates the new repo.
  repoKeyLookups.delete(getRepoKeyMemoKey(worktreePath, options))
  const repoKey = await resolveEffectiveUpstreamRepoKey(worktreePath, options)
  if (!repoKey) {
    clearEffectiveUpstreamStatusCaches()
    return
  }
  const nextGeneration = ++writeGenerationSequence
  repoWriteGeneration.set(repoKey, nextGeneration)
  while (repoWriteGeneration.size > MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES) {
    const oldest = repoWriteGeneration.keys().next()
    if (oldest.done) {
      break
    }
    evictedWriteGeneration = Math.max(
      evictedWriteGeneration,
      repoWriteGeneration.get(oldest.value) ?? 0
    )
    repoWriteGeneration.delete(oldest.value)
  }

  const worktreePrefix = `${worktreePath}\0${options.wslDistro ?? 'host'}\0`
  const matchesRepo = (cacheKey: string): boolean => {
    const trackedRepoKey = effectiveUpstreamStatusRepoKeys.get(cacheKey)
    return (
      trackedRepoKey === repoKey || trackedRepoKey == null || cacheKey.startsWith(worktreePrefix)
    )
  }

  for (const cacheKey of effectiveUpstreamStatusCache.keys()) {
    if (matchesRepo(cacheKey)) {
      effectiveUpstreamStatusCache.delete(cacheKey)
      pruneOrphanedRepoKey(cacheKey)
    }
  }
  for (const cacheKey of effectiveUpstreamStatusInFlight.keys()) {
    if (matchesRepo(cacheKey)) {
      effectiveUpstreamStatusInFlight.delete(cacheKey)
      pruneOrphanedRepoKey(cacheKey)
    }
  }
  for (const cacheKey of resolvedUpstreamNameCache.keys()) {
    if (matchesRepo(cacheKey)) {
      resolvedUpstreamNameCache.delete(cacheKey)
      pruneOrphanedRepoKey(cacheKey)
    }
  }
  for (const cacheKey of effectiveUpstreamStatusWriteGeneration.keys()) {
    if (matchesRepo(cacheKey)) {
      effectiveUpstreamStatusWriteGeneration.delete(cacheKey)
      pruneOrphanedRepoKey(cacheKey)
    }
  }
}

export function trimEffectiveUpstreamStatusGeneration(): void {
  for (const cacheKey of effectiveUpstreamStatusWriteGeneration.keys()) {
    if (
      effectiveUpstreamStatusWriteGeneration.size <= MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES
    ) {
      break
    }
    if (effectiveUpstreamStatusInFlight.has(cacheKey)) {
      continue
    }
    evictedWriteGeneration = Math.max(
      evictedWriteGeneration,
      effectiveUpstreamStatusWriteGeneration.get(cacheKey) ?? 0
    )
    effectiveUpstreamStatusWriteGeneration.delete(cacheKey)
    pruneOrphanedRepoKey(cacheKey)
  }
}

export function readCachedEffectiveUpstreamStatus(
  cacheKey: string,
  now: number
): GitUpstreamStatus | undefined {
  const entry = effectiveUpstreamStatusCache.get(cacheKey)
  if (!entry) {
    return undefined
  }
  if (entry.expiresAt <= now) {
    effectiveUpstreamStatusCache.delete(cacheKey)
    pruneOrphanedRepoKey(cacheKey)
    return undefined
  }
  return entry.status
}

export function rememberEffectiveUpstreamStatus(
  cacheKey: string,
  status: GitUpstreamStatus,
  now: number,
  canCacheNoUpstream: boolean,
  upstreamGone: boolean,
  writeGeneration: number,
  repoKey?: string | null
): void {
  // Positive state gates writes; probe each poll instead of caching stale permission to push.
  // A gone upstream's push target is config-only; status re-reads the tracked ref and rekeys once it returns.
  if (status.hasUpstream || (status.hasConfiguredPushTarget && !upstreamGone)) {
    effectiveUpstreamStatusCache.delete(cacheKey)
    effectiveUpstreamStatusWriteGeneration.set(cacheKey, ++writeGenerationSequence)
    trimEffectiveUpstreamStatusGeneration()
    pruneOrphanedRepoKey(cacheKey)
    return
  }
  if (getEffectiveUpstreamStatusWriteGeneration(cacheKey, repoKey) !== writeGeneration) {
    return
  }
  // Cacheable once the probe read origin/<branch>, or status keys the gone tracked ref.
  if (!canCacheNoUpstream) {
    return
  }
  // Cache negative state briefly to avoid repeated probes while allowing new refs to appear.
  effectiveUpstreamStatusCache.set(cacheKey, {
    status,
    expiresAt: now + EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_TTL_MS
  })
  while (effectiveUpstreamStatusCache.size > MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES) {
    const oldest = effectiveUpstreamStatusCache.keys().next()
    if (oldest.done) {
      break
    }
    effectiveUpstreamStatusCache.delete(oldest.value)
    evictedWriteGeneration = Math.max(
      evictedWriteGeneration,
      effectiveUpstreamStatusWriteGeneration.get(oldest.value) ?? 0
    )
    effectiveUpstreamStatusWriteGeneration.delete(oldest.value)
    pruneOrphanedRepoKey(oldest.value)
  }
  trimEffectiveUpstreamStatusGeneration()
}
