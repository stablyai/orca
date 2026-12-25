import { RuntimeClientError, RuntimeConnectionLostError, RuntimeRpcFailureError } from './types'

/** True when the wait ended without a reply, so the host may still be running the request. */
export function isReplyLost(error: unknown): error is RuntimeClientError {
  return (
    error instanceof RuntimeConnectionLostError ||
    (error instanceof RuntimeClientError && error.code === 'runtime_timeout')
  )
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
  const KeyedError =
    error instanceof RuntimeConnectionLostError ? RuntimeConnectionLostError : RuntimeClientError
  return new KeyedError(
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
