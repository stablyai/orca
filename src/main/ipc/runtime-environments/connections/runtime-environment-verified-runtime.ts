// Per-socket-generation cache for runtimeId verification on shared remote control connections.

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

const verifiedSharedRuntimeIds = new WeakMap<
  object,
  { socketGeneration: number; runtimeId: string }
>()

/**
 * Verify that `shared` is talking to `expectedRuntimeId` and return the socket generation that
 * proved it, or `null` if the server process changed or could not be proven. Reuses the cached
 * verification for the lifetime of the same live socket generation so pinned multi-RPC transfers
 * do not pay an extra `status.get` round-trip per chunk.
 */
export async function resolveVerifiedSharedRuntimeSocket(
  shared: VerifiedSharedControlSocket,
  call: Pick<RuntimeEnvironmentCall, 'timeoutMs' | 'signal' | 'idlePassive'>,
  expectedRuntimeId: string
): Promise<number | null> {
  const currentSocket = shared.socketGeneration.peek()
  const verified = shared.isReady() ? verifiedSharedRuntimeIds.get(shared) : undefined
  if (verified && currentSocket > 0 && verified.socketGeneration === currentSocket) {
    return verified.runtimeId === expectedRuntimeId ? currentSocket : null
  }
  let statusSocket: number | undefined
  const status = await shared.request<RuntimeStatus>(
    'status.get',
    undefined,
    call.timeoutMs,
    undefined,
    call.signal,
    {
      beforeSend: () => void (statusSocket = shared.socketGeneration.peek()),
      idlePassive: call.idlePassive
    }
  )
  if (!status.ok) {
    return null
  }
  if (
    statusSocket !== undefined &&
    statusSocket > 0 &&
    shared.socketGeneration.peek() === statusSocket
  ) {
    verifiedSharedRuntimeIds.set(shared, {
      socketGeneration: statusSocket,
      runtimeId: status.result.runtimeId
    })
  }
  if (status.result.runtimeId !== expectedRuntimeId || statusSocket === undefined) {
    return null
  }
  return statusSocket
}
