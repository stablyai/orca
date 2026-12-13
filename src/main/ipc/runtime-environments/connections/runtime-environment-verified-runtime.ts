import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import type { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type VerifiedSharedControlRuntime = { socketGeneration: number; runtimeId: string }

export type VerifiableSharedControlConnection = Pick<
  RemoteRuntimeSharedControlConnection,
  'isReady'
> & {
  socketGeneration: Pick<RemoteRuntimeSharedControlConnection['socketGeneration'], 'peek'>
  request: (
    method: 'status.get',
    params: undefined,
    timeoutMs: number,
    envelope: undefined,
    signal: AbortSignal | undefined,
    send: { beforeSend?: () => void; idlePassive?: boolean }
  ) => Promise<RuntimeRpcResponse<Pick<RuntimeStatus, 'runtimeId'>>>
}

const verifiedByConn = new WeakMap<
  VerifiableSharedControlConnection,
  VerifiedSharedControlRuntime
>()

export function verifiedSocket(shared: VerifiableSharedControlConnection) {
  const verified = verifiedByConn.get(shared)
  return shared.isReady() && verified?.socketGeneration === shared.socketGeneration.peek()
    ? verified
    : undefined
}

function recordVerifiedSharedControlRuntime(
  shared: VerifiableSharedControlConnection,
  socketGeneration: number | undefined,
  runtimeId: string
): void {
  if (
    socketGeneration !== undefined &&
    socketGeneration > 0 &&
    shared.isReady() &&
    shared.socketGeneration.peek() === socketGeneration
  ) {
    verifiedByConn.set(shared, { socketGeneration, runtimeId })
  }
}

export function observeSharedControlStatusResponse<TResult>(
  shared: VerifiableSharedControlConnection,
  readSocketGeneration: () => number | undefined,
  pending: Promise<RuntimeRpcResponse<TResult>>
): Promise<RuntimeRpcResponse<TResult>> {
  return pending.then((response) => {
    if (
      response.ok &&
      typeof response.result === 'object' &&
      response.result !== null &&
      'runtimeId' in response.result &&
      typeof response.result.runtimeId === 'string'
    ) {
      recordVerifiedSharedControlRuntime(shared, readSocketGeneration(), response.result.runtimeId)
    }
    return response
  })
}

/** Verify runtime identity once per live socketGeneration; re-probes after reconnect or when not ready. */
export async function resolveVerifiedSharedControlRuntime(
  shared: VerifiableSharedControlConnection,
  options: { timeoutMs: number; signal?: AbortSignal; idlePassive?: boolean }
): Promise<VerifiedSharedControlRuntime | null> {
  if (options.signal?.aborted) {
    throw abortSignalReason(options.signal)
  }
  const currentGeneration = shared.socketGeneration.peek()
  if (shared.isReady() && currentGeneration > 0) {
    const cached = verifiedByConn.get(shared)
    if (cached?.socketGeneration === currentGeneration) {
      return cached
    }
  }
  let statusSocket: number | undefined
  const status = await shared.request(
    'status.get',
    undefined,
    options.timeoutMs,
    undefined,
    options.signal,
    {
      beforeSend: () => void (statusSocket = shared.socketGeneration.peek()),
      idlePassive: options.idlePassive
    }
  )
  if (!status.ok || statusSocket === undefined) {
    return null
  }
  recordVerifiedSharedControlRuntime(shared, statusSocket, status.result.runtimeId)
  return { socketGeneration: statusSocket, runtimeId: status.result.runtimeId }
}
