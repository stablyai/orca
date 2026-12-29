import type { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { RuntimeRpcCallQueueOverloadError } from '#shared/remote-runtime/rpc/runtime-rpc-call-queue'
import type {
  RuntimeRpcFailure,
  RuntimeRpcResponse
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { runtimeEnvironmentManualDisconnectReason } from '../connectivity/runtime-environment-manual-disconnect'

export function manuallyDisconnectedResponse(
  environment: Awaited<ReturnType<typeof resolveEnvironment>>,
  data?: { requestSent: false }
): RuntimeRpcResponse<never> {
  return {
    id: 'runtime.manualDisconnect',
    ok: false,
    error: {
      code: 'runtime_manually_disconnected',
      message: runtimeEnvironmentManualDisconnectReason(environment.id),
      ...(data ? { data } : {})
    },
    _meta: { runtimeId: environment.runtimeId }
  }
}

/** The only fields of an error's data a window needs. */
function windowErrorData(error: Error): { data?: Record<string, boolean> } {
  const data = error instanceof RemoteRuntimeClientError ? error.data : undefined
  if (typeof data !== 'object' || data === null) {
    return {}
  }
  const known = {
    ...('requestSent' in data && data.requestSent === false ? { requestSent: false } : {}),
    ...('terminalsGone' in data && data.terminalsGone === true ? { terminalsGone: true } : {})
  }
  return Object.keys(known).length > 0 ? { data: known } : {}
}

export function runtimeEnvironmentCallFailure(
  environment: Awaited<ReturnType<typeof resolveEnvironment>>,
  method: string,
  error: unknown
): RuntimeRpcFailure | null {
  if (
    !(error instanceof RemoteRuntimeClientError) &&
    !(error instanceof RuntimeRpcCallQueueOverloadError)
  ) {
    return null
  }
  return {
    id: method,
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      ...windowErrorData(error)
    },
    _meta: { runtimeId: environment.runtimeId }
  }
}
