import {
  readRecentPathAnswer,
  writeRecentPathAnswer
} from '../../../../../../shared/file-links/recent-path-answers'

const EXPIRING_PATH_ANSWER_TTL_MS = 10_000
const REPO_MARKER_CACHE_KEY_SUFFIX = '\0repo-marker'

export type TerminalPathExistsProbe = { checkedAt: number; sequence: number }
type TerminalPathExistsCacheEntry = TerminalPathExistsProbe & { exists: boolean }
export type TerminalPathExistsCache = Map<string, TerminalPathExistsCacheEntry>

let lastTerminalPathExistsProbeSequence = 0

export function startTerminalPathExistsProbe(
  checkedAt: number = Date.now()
): TerminalPathExistsProbe {
  lastTerminalPathExistsProbeSequence += 1
  return { checkedAt, sequence: lastTerminalPathExistsProbeSequence }
}

export function readTerminalPathExistence(
  cache: TerminalPathExistsCache,
  key: string,
  now: number = Date.now()
): boolean | undefined {
  const entry = cache.get(key)
  if (entry === undefined) {
    return undefined
  }
  // Keep expired entries to reject older probes that complete after a newer result.
  if (
    (!entry.exists || isTerminalRepoMarkerCacheKey(key)) &&
    now - entry.checkedAt >= EXPIRING_PATH_ANSWER_TTL_MS
  ) {
    return undefined
  }
  return readRecentPathAnswer(cache, key)?.exists
}

/** Like readTerminalPathExistence, but tells a "missing" answer past its lifetime from no answer. */
export function readTerminalPathExistenceOrExpiry(
  cache: TerminalPathExistsCache,
  key: string,
  now: number = Date.now()
): boolean | 'expired-missing' | undefined {
  const exists = readTerminalPathExistence(cache, key, now)
  return exists === undefined && cache.get(key)?.exists === false ? 'expired-missing' : exists
}

/** For callers that reuse the last known answer, such as a click after the hover refreshed it. */
export function readTerminalPathExistenceIgnoringTtl(
  cache: TerminalPathExistsCache,
  key: string
): boolean | undefined {
  return readRecentPathAnswer(cache, key)?.exists
}

export function writeTerminalPathExistence(
  cache: TerminalPathExistsCache,
  key: string,
  exists: boolean,
  probe: TerminalPathExistsProbe = startTerminalPathExistsProbe()
): void {
  const existing = cache.get(key)
  if (existing && existing.sequence > probe.sequence) {
    return
  }
  writeRecentPathAnswer(cache, key, { exists, ...probe })
}

// Scope POSIX SSH paths by connection; local/runtime cache keys retain legacy scope.
export function getTerminalPathExistsCacheKey({
  absolutePath,
  connectionId,
  isRemoteRuntimePath,
  runtimeEnvironmentId
}: {
  absolutePath: string
  connectionId?: string | null
  isRemoteRuntimePath?: boolean
  runtimeEnvironmentId?: string | null
}): string {
  const runtimeId = runtimeEnvironmentId?.trim()
  if (isRemoteRuntimePath && runtimeId) {
    return `${runtimeId}\0${absolutePath}`
  }
  const sshConnectionId = connectionId?.trim()
  if (sshConnectionId) {
    return `ssh:${sshConnectionId}\0${absolutePath}`
  }
  return `${runtimeId || 'active'}\0${absolutePath}`
}

function isTerminalRepoMarkerCacheKey(key: string): boolean {
  return key.endsWith(REPO_MARKER_CACHE_KEY_SUFFIX)
}

/** A `.git` marker shares the path cache but has its own namespace and positive-answer lifetime. */
export function getTerminalRepoMarkerCacheKey(cacheKey: string): string {
  return `${cacheKey}${REPO_MARKER_CACHE_KEY_SUFFIX}`
}
