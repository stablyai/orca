import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import type { DaemonProcessHandle, DaemonSpawner } from '../../launch/daemon-spawner'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

const MAX_RETIRED_INCARNATIONS = 64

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
  pending: ObservedIncarnation | null
  /** Incarnation keys already reported dead or superseded by a newer live incarnation. */
  retiredKeys: Set<string>
}

// Scope death-dedup state to the spawner so adapter replacement cannot lose pending or retired history.
const spawnerDeathTrackers = new WeakMap<DaemonSpawner, DaemonDeathTracker>()

export function getDeathTracker(spawner: DaemonSpawner): DaemonDeathTracker {
  let tracker = spawnerDeathTrackers.get(spawner)
  if (!tracker) {
    tracker = { pending: null, retiredKeys: new Set<string>() }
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
  const liveHandle =
    handleInc && (!handleInc.key || !tracker.retiredKeys.has(handleInc.key)) ? handleInc : null
  const liveAuth =
    authInc && (!authInc.key || !tracker.retiredKeys.has(authInc.key)) ? authInc : null
  if (!liveHandle) {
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

export function emitPendingDeath(tracker: DaemonDeathTracker): void {
  const pending = tracker.pending
  if (!pending) {
    return
  }
  tracker.pending = null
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
