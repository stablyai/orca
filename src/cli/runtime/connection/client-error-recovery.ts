import { isMethodUnknown } from '#shared/older-versions/hosts-before'
import type { RuntimeRpcFailure } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeClientError, RuntimeConnectionLostError, RuntimeRpcFailureError } from './types'

/** True when the wait ended without a reply, so the host may still be running the request. */
export function isReplyLost(error: unknown): error is RuntimeClientError {
  return (
    !isRequestUnsent(error) &&
    (error instanceof RuntimeConnectionLostError ||
      (error instanceof RuntimeClientError && error.code === 'runtime_timeout'))
  )
}

/** The same failure in other words, so a refusal stays a refusal and a lost connection a lost connection. */
export function rewordClientError(
  error: RuntimeClientError,
  message: string,
  data: unknown
): RuntimeClientError {
  if (error instanceof RuntimeRpcFailureError) {
    return new RuntimeRpcFailureError({
      ...error.response,
      error: { ...error.response.error, message, data }
    })
  }
  return error instanceof RuntimeConnectionLostError
    ? new RuntimeConnectionLostError(error.code, message, data)
    : new RuntimeClientError(error.code, message, data)
}

/** A local app older than this CLI, often one still running after an update, knows fewer methods. */
export function localRefusal(response: RuntimeRpcFailure): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError(
    isMethodUnknown(response.error)
      ? {
          ...response,
          error: {
            ...response.error,
            message:
              'The running Orca is older than this command. The command works once Orca has been restarted or updated.'
          }
        }
      : response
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
  return rewordClientError(
    error,
    `${error.message} Orchestration mutation request ID: ${requestId}.`,
    data
  )
}

export function isRequestUnsentData(data: unknown): data is Record<string, unknown> {
  return (
    typeof data === 'object' && data !== null && 'requestSent' in data && data.requestSent === false
  )
}

/** True when this invocation never sent the request. */
export function isRequestUnsent(error: unknown): boolean {
  return error instanceof RuntimeClientError && isRequestUnsentData(error.data)
}

export function hasNoEffects(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    'effectsApplied' in data &&
    data.effectsApplied === false
  )
}
