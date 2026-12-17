import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

export type ObservedIncarnation = {
  key: string | null
  nonce: string | null
  pid: number | null
  startedAtMs: number | null
  identity: DaemonEndpointIdentity | null
  adopted: boolean
  eligibleForFlush?: boolean
  supersededKeys?: string[]
}

export function incarnationFromOwner(owner: DaemonPidOwner): ObservedIncarnation {
  const nonce = owner.launchNonce || null
  return {
    key: nonce
      ? `nonce:${nonce}`
      : owner.startedAtMs !== null
        ? `pid:${owner.pid}:${owner.startedAtMs}`
        : null,
    nonce,
    pid: owner.pid,
    startedAtMs: owner.startedAtMs,
    identity:
      owner.startedAtMs !== null && owner.launchNonce
        ? { pid: owner.pid, startedAtMs: owner.startedAtMs, launchNonce: owner.launchNonce }
        : null,
    adopted: false
  }
}

export function incarnationFromIdentity(
  identity: DaemonEndpointIdentity | null
): ObservedIncarnation | null {
  return identity ? incarnationFromOwner(identity) : null
}

export function incarnationFromHandle(
  handle: DaemonProcessHandle | null
): ObservedIncarnation | null {
  if (!handle) {
    return null
  }
  const adopted = handle.adopted === true
  if (handle.observedIdentity) {
    const id = handle.observedIdentity
    const nonce = id.launchNonce || handle.launchNonce || null
    return {
      key: nonce ? `nonce:${nonce}` : `pid:${id.pid}:${id.startedAtMs}`,
      nonce,
      pid: id.pid,
      startedAtMs: id.startedAtMs,
      identity: id,
      adopted
    }
  }
  const nonce = handle.launchNonce || null
  return {
    key: nonce ? `nonce:${nonce}` : null,
    nonce,
    pid: null,
    startedAtMs: null,
    identity: null,
    adopted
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
