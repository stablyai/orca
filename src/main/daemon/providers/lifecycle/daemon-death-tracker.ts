import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import type { DaemonProcessHandle, DaemonSpawner } from '../../launch/daemon-spawner'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

const MAX_RETIRED_INCARNATIONS = 64
const MAX_PENDING_DEATHS = 16

export type ObservedIncarnation = {
  key: string | null
  nonce: string | null
  pid: number | null
  startedAtMs: number | null
  identity: DaemonEndpointIdentity | null
  adopted: boolean
  supersededKeys?: string[]
}

export type DaemonDeathTracker = {
  /** Un-emitted dead incarnations preserved individually across throttles, quits, and adapter swaps. */
  pending: ObservedIncarnation[]
  /** Incarnation keys already reported dead or superseded; touched on access so pinned auth never evicts. */
  retiredKeys: Set<string>
}

// Scope death-dedup state to the spawner so adapter replacement cannot lose pending or retired history.
const spawnerDeathTrackers = new WeakMap<DaemonSpawner, DaemonDeathTracker>()

export function getDeathTracker(spawner: DaemonSpawner): DaemonDeathTracker {
  let tracker = spawnerDeathTrackers.get(spawner)
  if (!tracker) {
    tracker = { pending: [], retiredKeys: new Set<string>() }
    spawnerDeathTrackers.set(spawner, tracker)
  }
  return tracker
}

export function markKeyRetired(tracker: DaemonDeathTracker, key: string | null): void {
  if (!key) {
    return
  }
  tracker.retiredKeys.delete(key)
  tracker.retiredKeys.add(key)
  while (tracker.retiredKeys.size > MAX_RETIRED_INCARNATIONS) {
    const oldest = tracker.retiredKeys.values().next().value
    if (oldest === undefined) {
      break
    }
    tracker.retiredKeys.delete(oldest)
  }
}

function isRetiredOrPinnedStale(
  tracker: DaemonDeathTracker,
  candidate: ObservedIncarnation | null
): boolean {
  if (!candidate?.key) {
    return false
  }
  if (tracker.retiredKeys.has(candidate.key)) {
    // Refresh in LRU so a pinned stale auth identity cannot be evicted after 64+ launches.
    markKeyRetired(tracker, candidate.key)
    return true
  }
  return tracker.pending.some((item) => item.supersededKeys?.includes(candidate.key!) === true)
}

export function incarnationFromIdentity(
  identity: DaemonEndpointIdentity | null
): ObservedIncarnation | null {
  if (!identity) {
    return null
  }
  return {
    key: identity.launchNonce
      ? `nonce:${identity.launchNonce}`
      : `pid:${identity.pid}:${identity.startedAtMs}`,
    nonce: identity.launchNonce || null,
    pid: identity.pid,
    startedAtMs: identity.startedAtMs,
    identity,
    adopted: false
  }
}

export function incarnationFromHandle(
  handle: DaemonProcessHandle | null
): ObservedIncarnation | null {
  if (!handle) {
    return null
  }
  if (handle.observedIdentity) {
    const id = handle.observedIdentity
    const nonce = id.launchNonce || handle.launchNonce || null
    return {
      key: nonce ? `nonce:${nonce}` : `pid:${id.pid}:${id.startedAtMs}`,
      nonce,
      pid: id.pid,
      startedAtMs: id.startedAtMs,
      identity: id,
      adopted: handle.adopted === true
    }
  }
  if (handle.launchNonce) {
    return {
      key: `nonce:${handle.launchNonce}`,
      nonce: handle.launchNonce,
      pid: null,
      startedAtMs: null,
      identity: null,
      adopted: handle.adopted === true
    }
  }
  return {
    key: null,
    nonce: null,
    pid: null,
    startedAtMs: null,
    identity: null,
    adopted: handle.adopted === true
  }
}

export function sameObservedIncarnation(a: ObservedIncarnation, b: ObservedIncarnation): boolean {
  if (a.identity && b.identity) {
    return sameEndpointIdentity(a.identity, b.identity)
  }
  if (a.nonce && b.nonce) {
    return a.nonce === b.nonce
  }
  return a.key !== null && b.key !== null && a.key === b.key
}

export function selectActiveIncarnation(
  handleInc: ObservedIncarnation | null,
  authInc: ObservedIncarnation | null,
  tracker: DaemonDeathTracker
): ObservedIncarnation | null {
  const liveHandle = handleInc && !isRetiredOrPinnedStale(tracker, handleInc) ? handleInc : null
  const liveAuth = authInc && !isRetiredOrPinnedStale(tracker, authInc) ? authInc : null
  if (!liveHandle) {
    if (
      liveAuth?.startedAtMs !== null &&
      liveAuth !== null &&
      tracker.pending.some(
        (item) => item.startedAtMs !== null && liveAuth.startedAtMs! < item.startedAtMs
      )
    ) {
      return null
    }
    return liveAuth
  }
  if (!liveAuth) {
    return liveHandle
  }
  if (sameObservedIncarnation(liveHandle, liveAuth)) {
    return {
      key: liveHandle.key ?? liveAuth.key,
      nonce: liveHandle.nonce ?? liveAuth.nonce,
      pid: liveHandle.pid ?? liveAuth.pid,
      startedAtMs: liveHandle.startedAtMs ?? liveAuth.startedAtMs,
      identity: liveHandle.identity ?? liveAuth.identity,
      adopted: liveHandle.adopted
    }
  }
  const preferAuth =
    liveHandle.startedAtMs !== null && liveAuth.startedAtMs !== null
      ? liveAuth.startedAtMs >= liveHandle.startedAtMs
      : liveHandle.startedAtMs === null && (liveHandle.adopted || !liveHandle.nonce)
  const [newer, older] = preferAuth ? [liveAuth, liveHandle] : [liveHandle, liveAuth]
  return {
    ...newer,
    supersededKeys: older.key ? [older.key] : undefined
  }
}

export function recordPendingDeath(
  tracker: DaemonDeathTracker,
  incarnation: ObservedIncarnation | null
): void {
  if (!incarnation) {
    return
  }
  const existing = tracker.pending.find((item) => sameObservedIncarnation(item, incarnation))
  if (existing) {
    if (existing.pid === null && incarnation.pid !== null) {
      existing.pid = incarnation.pid
    }
    if (incarnation.supersededKeys?.length) {
      existing.supersededKeys = [
        ...new Set([...(existing.supersededKeys ?? []), ...incarnation.supersededKeys])
      ]
    }
    return
  }
  tracker.pending.push(incarnation)
  while (tracker.pending.length > MAX_PENDING_DEATHS) {
    const dropped = tracker.pending.shift()
    if (dropped) {
      markKeyRetired(tracker, dropped.key)
    }
  }
}

export function dropReadoptedSurvivor(
  tracker: DaemonDeathTracker,
  nextHandle: DaemonProcessHandle | null,
  nextInc: ObservedIncarnation | null
): void {
  if (nextHandle?.adopted !== true || !nextInc) {
    return
  }
  tracker.pending = tracker.pending.filter((item) => !sameObservedIncarnation(item, nextInc))
}

export function emitPendingDeaths(tracker: DaemonDeathTracker): void {
  if (tracker.pending.length === 0) {
    return
  }
  const toEmit = tracker.pending.splice(0)
  for (const pending of toEmit) {
    markKeyRetired(tracker, pending.key)
    for (const key of pending.supersededKeys ?? []) {
      markKeyRetired(tracker, key)
    }
    try {
      console.warn(daemonDiedRespawnMessage(undefined, pending.pid))
    } catch {
      // Diagnostics must never reject a completed recovery or drop its adoption lease.
    }
    try {
      trackDaemonRetired('died_respawn')
    } catch {
      // Telemetry must never reject a completed recovery or drop its adoption lease.
    }
  }
}
