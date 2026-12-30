import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isRuntimeStatusCompatible } from './runtime-protocol-compat'

/** The capability as last probed, without waiting (for synchronous terminal replies); null before
 *  the environment's first status probe. */
export function readCachedRuntimeEnvironmentCapability(
  environmentId: string,
  capability: RuntimeCapability
): boolean | null {
  const status = runtimeCompatibilityChecks.get(environmentId.trim())?.status
  return status ? status.capabilities?.includes(capability) === true : null
}

const RUNTIME_COMPATIBILITY_CACHE_MAX = 32

const RECENT_RUNTIME_COMPATIBILITY_FAILURE_TTL_MS = 60_000

// Why: capability verdicts must eventually follow a saved environment's version changes.
export const RUNTIME_CAPABILITY_STATUS_TTL_MS = 60_000

export type RuntimeCompatibilityCacheEntry = {
  check: Promise<void>
  failedAt: number | null
  previousFailure?: RuntimeCompatibilityCacheEntry
  directSendQueuedAt?: number
  // False while probing so recovery can drop a doomed pending compatibility check.
  provenCompatible: boolean
  status: RuntimeStatus | null
  statusCheckedAt: number | null
  // Why: statusCheckedAt is cleared after a negative verdict to force async re-probes; the sync
  // peek keeps answering from this so many mounts on an old host do not each fire status.get.
  statusObservedAt: number | null
  /** Probed for an automatic caller (tagged background): its machine never woke an idle host for
   *  it, so its refusal is no verdict for a person's call, which may wake the host. */
  background?: true
  /** Its probe could wake an idle WSL host, so its failure may be that wake's, not a joiner's. */
  wslWake?: true
}

export const runtimeCompatibilityChecks = new Map<string, RuntimeCompatibilityCacheEntry>()
const compatibilityStatusListeners = new Set<(environmentId: string) => void>()

/** Fires with the changed environment id, or `''` when the whole cache clears. */
export function subscribeRuntimeCompatibilityStatus(
  listener: (environmentId: string) => void
): () => void {
  compatibilityStatusListeners.add(listener)
  return () => compatibilityStatusListeners.delete(listener)
}

export function notifyRuntimeCompatibilityStatusChanged(environmentId: string): void {
  for (const listener of compatibilityStatusListeners) {
    listener(environmentId)
  }
}

/** A pending probe by default; an observed status is proof of itself. */
export function compatibilityEntry(
  status: RuntimeStatus | null = null,
  provenCompatible = status !== null
): RuntimeCompatibilityCacheEntry {
  const statusCheckedAt = status ? Date.now() : null
  return {
    check: Promise.resolve(),
    failedAt: null,
    provenCompatible,
    status,
    statusCheckedAt,
    statusObservedAt: statusCheckedAt
  }
}

// A pending failure may predate this send. Other readers must not inherit its retry window.
export function canJoinCompatibilityCheck(
  entry: RuntimeCompatibilityCacheEntry,
  queuedAt?: number
): boolean {
  if (entry.provenCompatible) {
    return true
  }
  return queuedAt === undefined
    ? entry.directSendQueuedAt === undefined || entry.failedAt !== null
    : entry.directSendQueuedAt !== undefined && queuedAt <= entry.directSendQueuedAt
}

export function getCachedRuntimeCompatibilityCheck(
  environmentId: string,
  options: { reuseRecentCompatibilityFailure?: boolean }
): RuntimeCompatibilityCacheEntry | null {
  const cached = runtimeCompatibilityChecks.get(environmentId)
  if (!cached) {
    return null
  }
  if (
    cached.failedAt !== null &&
    Date.now() - cached.failedAt >= RECENT_RUNTIME_COMPATIBILITY_FAILURE_TTL_MS
  ) {
    runtimeCompatibilityChecks.delete(environmentId)
    return null
  }
  if (cached.failedAt !== null && options.reuseRecentCompatibilityFailure !== true) {
    return null
  }
  runtimeCompatibilityChecks.delete(environmentId)
  runtimeCompatibilityChecks.set(environmentId, cached)
  const failure = cached.previousFailure
  if (
    options.reuseRecentCompatibilityFailure &&
    failure?.failedAt != null &&
    Date.now() - failure.failedAt < RECENT_RUNTIME_COMPATIBILITY_FAILURE_TTL_MS
  ) {
    return failure
  }
  return cached
}

export function rememberRuntimeEnvironmentCompatibility(
  environmentId: string,
  entry: RuntimeCompatibilityCacheEntry
): void {
  const previous = runtimeCompatibilityChecks.get(environmentId)
  const previousStatus = previous?.status ?? null
  // Catalog reads can still reuse the outage while a chat send checks for recovery.
  if (entry.directSendQueuedAt !== undefined && previous) {
    entry.previousFailure = previous.failedAt !== null ? previous : previous.previousFailure
  }
  // Why: saved/removed remote runtimes can churn through unique ids in long
  // renderer sessions; compatibility cache entries should not grow forever.
  runtimeCompatibilityChecks.delete(environmentId)
  runtimeCompatibilityChecks.set(environmentId, entry)
  while (runtimeCompatibilityChecks.size > RUNTIME_COMPATIBILITY_CACHE_MAX) {
    const oldest = runtimeCompatibilityChecks.keys().next().value
    if (oldest === undefined) {
      break
    }
    const evictedStatus = runtimeCompatibilityChecks.get(oldest)?.status ?? null
    runtimeCompatibilityChecks.delete(oldest)
    if (evictedStatus !== null) {
      notifyRuntimeCompatibilityStatusChanged(oldest)
    }
  }
  if (entry.status !== previousStatus) {
    notifyRuntimeCompatibilityStatusChanged(environmentId)
  }
}

// Why: a live status answer invalidates failures and pending probes from the
// dropped connection; only proven-compatible successes remain reusable.
export function clearRecentRuntimeCompatibilityFailure(
  environmentId: string,
  observedStatus?: RuntimeStatus
): void {
  const trimmed = environmentId.trim()
  if (!trimmed) {
    return
  }
  const cached = runtimeCompatibilityChecks.get(trimmed)
  if (
    cached &&
    (!cached.provenCompatible ||
      (observedStatus &&
        cached.status !== null &&
        cached.status.runtimeId !== observedStatus.runtimeId))
  ) {
    // Why: a saved endpoint can reconnect to a different runtime version; its predecessor's
    // positive capability verdict must not route a structured request to the replacement.
    runtimeCompatibilityChecks.delete(trimmed)
    // Why (STA-11921): the host publishes a probe's answer before settling it, so the detached
    // probe never records it; the published answer is the proof synchronous readers need.
    const answersPendingProbe = cached.failedAt === null && !cached.provenCompatible
    if (observedStatus && answersPendingProbe && isRuntimeStatusCompatible(observedStatus)) {
      rememberRuntimeEnvironmentCompatibility(trimmed, compatibilityEntry(observedStatus))
    }
  }
}

export function invalidateRuntimeCompatibilityStatusIfStale(
  environmentId: string,
  staleRuntimeId?: string
): void {
  const trimmed = environmentId.trim()
  const cached = trimmed ? runtimeCompatibilityChecks.get(trimmed) : undefined
  if (cached?.provenCompatible && (staleRuntimeId ?? null) === (cached.status?.runtimeId ?? null)) {
    runtimeCompatibilityChecks.delete(trimmed)
    notifyRuntimeCompatibilityStatusChanged(trimmed)
  }
}

export function clearRuntimeCompatibilityCache(environmentId?: string | null): void {
  const trimmed = environmentId?.trim()
  if (trimmed) {
    if (runtimeCompatibilityChecks.delete(trimmed)) {
      notifyRuntimeCompatibilityStatusChanged(trimmed)
    }
    return
  }
  if (runtimeCompatibilityChecks.size > 0) {
    runtimeCompatibilityChecks.clear()
    notifyRuntimeCompatibilityStatusChanged('')
  }
}

export function markRuntimeEnvironmentCompatible(
  environmentId: string,
  status?: RuntimeStatus
): void {
  const trimmed = environmentId.trim()
  if (!trimmed) {
    return
  }
  rememberRuntimeEnvironmentCompatibility(trimmed, compatibilityEntry(status ?? null, true))
}

/** The runtime the last observed status named for this environment, if any. Never issues a request. */
export function observedRuntimeEnvironmentRuntimeId(environmentId: string): string | undefined {
  return runtimeCompatibilityChecks.get(environmentId.trim())?.status?.runtimeId
}

/**
 * Synchronous capability verdict from an already-cached status, positive or negative, within the
 * capability TTL; `undefined` when no fresh status is cached. Never issues a request.
 */
export function peekRuntimeEnvironmentCapability(
  environmentId: string,
  capability: RuntimeCapability,
  runtimeId?: string
): boolean | undefined {
  const cached = runtimeCompatibilityChecks.get(environmentId.trim())
  if (
    !cached ||
    cached.failedAt !== null ||
    !cached.status ||
    (runtimeId !== undefined && cached.status.runtimeId !== runtimeId) ||
    cached.statusObservedAt === null ||
    Date.now() - cached.statusObservedAt >= RUNTIME_CAPABILITY_STATUS_TTL_MS
  ) {
    return undefined
  }
  return cached.status.capabilities?.includes(capability) === true
}
