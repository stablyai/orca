import type { RuntimeRpcFailure } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { rebuildDispatchRefusal } from '../../../shared/orchestration/orchestration-dispatch-refusal-contract'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'

/** The failure for a server's response. A dispatch refusal names this CLI, not the server's. */
export function rpcFailureFromResponse(response: RuntimeRpcFailure): RuntimeRpcFailureError {
  const { code, message, data } = response.error
  const refusal = rebuildDispatchRefusal(code, message, data)
  if (!refusal) {
    return new RuntimeRpcFailureError(response)
  }
  const sent = typeof data === 'object' ? data : {}
  return new RuntimeRpcFailureError({
    ...response,
    error: { code, message: refusal.message, data: { ...sent, ...refusal.data } }
  })
}

export function attachMutationRecovery(
  error: unknown,
  requestId: string | undefined,
  originalCommand?: string[],
  unsent = false
): unknown {
  if (!requestId || !(error instanceof RuntimeClientError)) {
    return error
  }
  // A refusal that applied nothing is final; a request id would read as an unknown outcome.
  if (!unsent && hasNoEffects(error.data)) {
    return error
  }
  const data = {
    ...(error.data && typeof error.data === 'object' ? error.data : {}),
    orchestrationRequestId: requestId,
    ...(originalCommand ? { originalCommand } : {}),
    ...(unsent ? { requestSent: false } : {})
  }
  if (error instanceof RuntimeRpcFailureError) {
    return new RuntimeRpcFailureError({
      ...error.response,
      error: {
        ...error.response.error,
        message: `${error.message} Orchestration mutation request ID: ${requestId}.`,
        data
      }
    })
  }
  return new RuntimeClientError(
    error.code,
    `${error.message} Orchestration mutation request ID: ${requestId}.`,
    data
  )
}

/** True when this invocation never sent the request. */
export function isRequestUnsent(error: unknown): boolean {
  const data: unknown = error instanceof RuntimeClientError ? error.data : undefined
  return (
    typeof data === 'object' && data !== null && 'requestSent' in data && data.requestSent === false
  )
}

export function hasNoEffects(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    'effectsApplied' in data &&
    data.effectsApplied === false
  )
}
