import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import { getStatusLineStatsCacheKey } from '../status/status-branch-line-total-input'

const PUSH_TARGET_STATUS_CACHE_TTL_MS = 60_000
const MAX_PUSH_TARGET_STATUS_CACHE_ENTRIES = 512

type CacheEntry = { status: GitUpstreamStatus; expiresAt: number; pathScope: string }

let cacheSequence = 0
let cacheGlobalEpoch = 0
let inFlightCount = 0

const statusCache = new BoundedMap<string, CacheEntry>({
  maxEntries: MAX_PUSH_TARGET_STATUS_CACHE_ENTRIES
})
const pathGen = new BoundedMap<string, number>({
  maxEntries: MAX_PUSH_TARGET_STATUS_CACHE_ENTRIES,
  onEvict: (evictedGen) => {
    cacheGlobalEpoch = Math.max(cacheGlobalEpoch, evictedGen)
  }
})

function pathScopeOf(worktreePath: string): string {
  const normalized = worktreePath.replace(/[\\/]+$/, '') || worktreePath
  return process.platform === 'win32' ? normalized.replace(/\\/g, '/').toLowerCase() : normalized
}

export function clearPushTargetStatusCache(): void {
  statusCache.clear()
  pathGen.clear()
  cacheGlobalEpoch = ++cacheSequence
}

export function clearPushTargetStatusCacheForWorktrees(worktreePaths: readonly string[]): void {
  if (worktreePaths.length === 0 || (statusCache.size === 0 && inFlightCount === 0)) {
    return
  }
  if (worktreePaths.length >= MAX_PUSH_TARGET_STATUS_CACHE_ENTRIES) {
    clearPushTargetStatusCache()
    return
  }
  const scopes = new Set(worktreePaths.map(pathScopeOf))
  for (const [key, entry] of statusCache.entries()) {
    if (scopes.has(entry.pathScope)) {
      statusCache.delete(key)
    }
  }
  if (inFlightCount > 0) {
    for (const scope of scopes) {
      pathGen.set(scope, ++cacheSequence)
    }
  }
}

export async function readCachedOrProbePushTargetStatus(
  worktreePath: string,
  head: string | undefined,
  pushTarget: GitPushTarget,
  options: { wslDistro?: string; bypassCache?: boolean },
  probe: () => Promise<GitUpstreamStatus>
): Promise<GitUpstreamStatus> {
  const key = `${getStatusLineStatsCacheKey(worktreePath, options)}\0${stableInFlightKey([
    head ?? '',
    pushTarget.remoteName,
    pushTarget.branchName,
    pushTarget.remoteUrl ?? null,
    pushTarget.remoteCreated ?? null
  ])}`
  if (!options.bypassCache) {
    const cached = statusCache.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.status
    }
    if (cached) {
      statusCache.delete(key)
    }
  }
  const scope = pathScopeOf(worktreePath)
  const generation = Math.max(cacheGlobalEpoch, pathGen.get(scope) ?? 0)
  inFlightCount += 1
  try {
    const status = await probe()
    if (Math.max(cacheGlobalEpoch, pathGen.get(scope) ?? 0) === generation) {
      statusCache.set(key, {
        status,
        expiresAt: Date.now() + PUSH_TARGET_STATUS_CACHE_TTL_MS,
        pathScope: scope
      })
    }
    return status
  } finally {
    inFlightCount -= 1
    if (inFlightCount === 0 && pathGen.size > 0) {
      pathGen.clear()
    }
  }
}
