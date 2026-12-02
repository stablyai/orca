import { ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeClient } from '../../runtime/client'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  type RuntimeCallOptions
} from '../../runtime/connection/types'

const UNSUPPORTED_INTERRUPT_MESSAGE =
  "This Orca doesn't support orchestration send --interrupt yet."

export function interruptSendRecoveryError(error: unknown): unknown {
  if (
    !(error instanceof RuntimeClientError) ||
    ![
      'runtime_unavailable',
      'remote_runtime_unavailable',
      'runtime_timeout',
      'operation_unknown'
    ].includes(error.code)
  ) {
    return error
  }
  const message =
    `${error.message}\n` +
    'If Orca stopped before saving the message, the interrupt may have reached the worker without the mail. Check the inbox and resend if the message is absent.'
  return error instanceof RuntimeRpcFailureError
    ? new RuntimeRpcFailureError({
        ...error.response,
        error: { ...error.response.error, message }
      })
    : new RuntimeClientError(error.code, message, error.data)
}

function assertInterruptCapability(capabilities: readonly unknown[]): void {
  if (!capabilities.includes(ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('unsupported_capability', UNSUPPORTED_INTERRUPT_MESSAGE)
  }
}

export async function resolveSendInterruptFlag(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<{ interrupt: true | undefined; runtimeId: string | undefined }> {
  const interruptFlag = flags.get('interrupt')
  if (typeof interruptFlag === 'string') {
    throw new RuntimeClientError('invalid_argument', '--interrupt does not take a value.')
  }
  if (interruptFlag !== true) {
    return { interrupt: undefined, runtimeId: undefined }
  }
  const contract = await client.ensureOrchestrationContractCompatible()
  assertInterruptCapability(contract.capabilities)
  return { interrupt: true, runtimeId: contract.runtimeId }
}

export function buildSendCallOptions(
  dispatchCapability: string | undefined,
  interrupt: true | undefined,
  interruptRuntimeId: string | undefined,
  sendParams: Record<string, unknown>
): RuntimeCallOptions | undefined {
  if (!dispatchCapability && !interrupt) {
    return undefined
  }
  return {
    ...(dispatchCapability ? { orchestrationCapability: dispatchCapability } : {}),
    ...(interrupt
      ? {
          ...(interruptRuntimeId ? { preflightRuntimeId: interruptRuntimeId } : {}),
          requestSelection: {
            paramsForStatus: (status: unknown) => {
              const caps =
                typeof status === 'object' &&
                status !== null &&
                'capabilities' in status &&
                Array.isArray(status.capabilities)
                  ? status.capabilities
                  : []
              assertInterruptCapability(caps)
              return sendParams
            }
          }
        }
      : {})
  }
}
