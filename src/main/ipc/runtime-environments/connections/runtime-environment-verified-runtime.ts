// Per-socket-generation cache and in-flight coalescing for runtimeId verification on shared remote control connections.

import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeEnvironmentCall } from '../requests/runtime-environment-call'

export type VerifiedSharedControlSocket = {
  isReady: () => boolean
  socketGeneration: { peek: () => number }
  request: <TResult>(
    method: string,
    params: unknown,
    timeoutMs: number,
    envelope?: undefined,
    signal?: AbortSignal,
    options?: { beforeSend?: () => void; idlePassive?: boolean }
  ) => Promise<RuntimeRpcResponse<TResult>>
}

type VerifiedRuntimeEntry = { socketGeneration: number; runtimeId: string }
type InFlightVerificationEntry = {
  socketGeneration: number
  promise: Promise<VerifiedRuntimeEntry | null>
}

const verifiedSharedRuntimeIds = new WeakMap<object, VerifiedRuntimeEntry>()
const inFlightSharedRuntimeVerifications = new WeakMap<object, InFlightVerificationEntry>()

/**
 * Verify that `shared` is talking to `expectedRuntimeId` and return the socket generation that
 * proved it, or `null` if the server process changed or could not be proven. Reuses both the
 * completed cache and any in-flight verification for the lifetime of the same live socket
 * generation so concurrent and pinned multi-RPC transfers share one `status.get` round-trip.
 */
export async function resolveVerifiedSharedRuntimeSocket(
  shared: VerifiedSharedControlSocket,
  call: Pick<RuntimeEnvironmentCall, 'timeoutMs' | 'signal' | 'idlePassive'>,
  expectedRuntimeId: string
): Promise<number | null> {
  call.signal?.throwIfAborted()
  const currentSocket = shared.socketGeneration.peek()
  const verified = shared.isReady() ? verifiedSharedRuntimeIds.get(shared) : undefined
  if (verified && currentSocket > 0 && verified.socketGeneration === currentSocket) {
    return verified.runtimeId === expectedRuntimeId ? currentSocket : null
  }

  let inFlight =
    shared.isReady() && currentSocket > 0
      ? inFlightSharedRuntimeVerifications.get(shared)
      : undefined
  if (!inFlight || inFlight.socketGeneration !== currentSocket) {
    const verificationPromise = (async (): Promise<VerifiedRuntimeEntry | null> => {
      let statusSocket: number | undefined
      const status = await shared.request<RuntimeStatus>(
        'status.get',
        undefined,
        call.timeoutMs,
        undefined,
        // Keep the shared verification independent of any single caller's cancellation;
        // each caller applies its own AbortSignal locally below.
        undefined,
        {
          beforeSend: () => void (statusSocket = shared.socketGeneration.peek()),
          idlePassive: call.idlePassive
        }
      )
      if (!status.ok || statusSocket === undefined || statusSocket <= 0) {
        return null
      }
      const entry: VerifiedRuntimeEntry = {
        socketGeneration: statusSocket,
        runtimeId: status.result.runtimeId
      }
      if (shared.socketGeneration.peek() === statusSocket) {
        verifiedSharedRuntimeIds.set(shared, entry)
      }
      return entry
    })()

    if (currentSocket > 0) {
      const tracked: InFlightVerificationEntry = {
        socketGeneration: currentSocket,
        promise: verificationPromise
      }
      inFlightSharedRuntimeVerifications.set(shared, tracked)
      void verificationPromise
        .catch(() => {})
        .finally(() => {
          if (inFlightSharedRuntimeVerifications.get(shared) === tracked) {
            inFlightSharedRuntimeVerifications.delete(shared)
          }
        })
      inFlight = tracked
    } else {
      const entry = await waitForPromiseWithSignal(verificationPromise, call.signal)
      return entry && entry.runtimeId === expectedRuntimeId ? entry.socketGeneration : null
    }
  }

  const entry = await waitForPromiseWithSignal(inFlight.promise, call.signal)
  if (!entry || entry.runtimeId !== expectedRuntimeId) {
    return null
  }
  return entry.socketGeneration
}
