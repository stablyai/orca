import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  DaemonEndpointOwnershipError,
  DaemonOperationCanceledError
} from '../../launch/daemon-endpoint-adoption'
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

export function pickNewerCandidate(
  left: ObservedIncarnation,
  right: ObservedIncarnation
): ObservedIncarnation {
  if (sameObservedIncarnation(left, right)) {
    const supersededKeys = [
      ...new Set([...(left.supersededKeys ?? []), ...(right.supersededKeys ?? [])])
    ]
    return {
      key: left.key ?? right.key,
      nonce: left.nonce ?? right.nonce,
      pid: left.pid ?? right.pid,
      startedAtMs: left.startedAtMs ?? right.startedAtMs,
      identity: left.identity ?? right.identity,
      adopted: left.adopted && right.adopted,
      ...(supersededKeys.length > 0 ? { supersededKeys } : {})
    }
  }
  const preferRight =
    left.startedAtMs !== null && right.startedAtMs !== null
      ? right.startedAtMs >= left.startedAtMs
      : left.startedAtMs === null && (left.adopted || !left.nonce)
  const [newer, older] = preferRight ? [right, left] : [left, right]
  const supersededKeys = [
    ...new Set([
      ...(newer.supersededKeys ?? []),
      ...(older.supersededKeys ?? []),
      ...(older.key ? [older.key] : [])
    ])
  ]
  return { ...newer, ...(supersededKeys.length > 0 ? { supersededKeys } : {}) }
}

/** Distinguish real abort/cleanup/handover/restart cancellations from unrelated ordinary launch failures. */
export function isLaunchCancellationError(error: unknown, launchSignal: AbortSignal): boolean {
  if (error instanceof DaemonOperationCanceledError) {
    return true
  }
  if (error instanceof DaemonEndpointOwnershipError && error.canceled === true) {
    return true
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true
  }
  if (launchSignal.aborted) {
    if (error === launchSignal.reason) {
      return true
    }
    if (
      error instanceof Error &&
      launchSignal.reason instanceof Error &&
      error.message === launchSignal.reason.message
    ) {
      return true
    }
  }
  return error instanceof Error && error.message === 'Provider startup canceled during uninstall'
}

export function exitMatchForIncarnation(incarnation: ObservedIncarnation) {
  return {
    pid: incarnation.pid,
    launchNonce: incarnation.nonce,
    startedAtMs: incarnation.startedAtMs
  }
}

export async function runSerializedQueue<T>(
  state: { tail: Promise<void> },
  operation: () => Promise<T>
): Promise<T> {
  const previous = state.tail
  const { promise: current, resolve: release } = Promise.withResolvers<void>()
  state.tail = previous.then(
    () => current,
    () => current
  )
  await previous.catch(() => {})
  try {
    return await operation()
  } finally {
    release()
  }
}
