import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { resolvedUpstreamNameCache } from './resolved-upstream-name-cache'

const EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_TTL_MS = 5 * 60_000
export const MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES = 512

type EffectiveUpstreamStatusCacheEntry = {
  expiresAt: number
  status: GitUpstreamStatus
}

const effectiveUpstreamStatusCache = new Map<string, EffectiveUpstreamStatusCacheEntry>()
export const effectiveUpstreamStatusInFlight = new Map<string, Promise<GitUpstreamStatus>>()

export const effectiveUpstreamStatusWriteGeneration = new Map<string, number>()
let writeGenerationSequence = 0
let evictedWriteGeneration = 0

export function getEffectiveUpstreamStatusWriteGeneration(cacheKey: string): number {
  return effectiveUpstreamStatusWriteGeneration.get(cacheKey) ?? evictedWriteGeneration
}

export function getEffectiveUpstreamStatusCacheKey(
  worktreePath: string,
  branchName: string,
  upstreamName: string | undefined,
  options: GitRuntimeOptions = {}
): string {
  return [worktreePath, options.wslDistro ?? 'host', branchName, upstreamName ?? ''].join('\0')
}

// Fetch moves origin/* for every worktree of the repo and the cache key has no repo identity, so drop all.
export function clearEffectiveUpstreamStatusCaches(): void {
  effectiveUpstreamStatusCache.clear()
  effectiveUpstreamStatusInFlight.clear()
  // A branch tracking origin/main may now have origin/<branch>; re-resolve instead of revalidating the old name.
  resolvedUpstreamNameCache.clear()
  // Probes begun before this point carry an older generation and must not write their stale answer back.
  effectiveUpstreamStatusWriteGeneration.clear()
  evictedWriteGeneration = ++writeGenerationSequence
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
    return undefined
  }
  return entry.status
}

export function rememberEffectiveUpstreamStatus(
  cacheKey: string,
  status: GitUpstreamStatus,
  now: number,
  probedSameNameOriginRef: boolean,
  writeGeneration: number
): void {
  // Positive state gates writes; probe each poll instead of caching stale permission to push.
  if (status.hasUpstream || status.hasConfiguredPushTarget) {
    effectiveUpstreamStatusCache.delete(cacheKey)
    effectiveUpstreamStatusWriteGeneration.set(cacheKey, ++writeGenerationSequence)
    trimEffectiveUpstreamStatusGeneration()
    return
  }
  if (
    (effectiveUpstreamStatusWriteGeneration.get(cacheKey) ?? evictedWriteGeneration) !==
    writeGeneration
  ) {
    return
  }
  if (!probedSameNameOriginRef) {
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
  }
  trimEffectiveUpstreamStatusGeneration()
}
