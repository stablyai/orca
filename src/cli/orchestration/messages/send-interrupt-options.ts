import {
  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalStringFlag } from '../../arguments/flags'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'

export type SendDeliveryMode = 'queue' | 'immediate'

const UNSUPPORTED_INTERRUPT_MESSAGE =
  "This Orca doesn't support orchestration send --interrupt yet."
const UNSUPPORTED_DELIVERY_MODE_MESSAGE =
  "This Orca doesn't support orchestration send --delivery immediate yet."

function assertCapability(capabilities: readonly unknown[], cap: string, message: string): void {
  if (!capabilities.includes(cap)) {
    throw new RuntimeClientError('unsupported_capability', message)
  }
}

export async function resolveSendDeliveryOptions(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<{
  interrupt: true | undefined
  delivery: SendDeliveryMode | undefined
  runtimeId: string | undefined
}> {
  const interrupt = flags.get('interrupt') === true ? true : undefined
  const rawDelivery = getOptionalStringFlag(flags, 'delivery')
  if (rawDelivery !== undefined && rawDelivery !== 'queue' && rawDelivery !== 'immediate') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid --delivery value "${rawDelivery}". Expected "queue" or "immediate".`
    )
  }
  const delivery: SendDeliveryMode | undefined = rawDelivery
  if (interrupt && delivery === 'immediate') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--delivery immediate cannot be combined with --interrupt.'
    )
  }
  if (!interrupt && delivery !== 'immediate') {
    return { interrupt: undefined, delivery, runtimeId: undefined }
  }
  const contract = await client.ensureOrchestrationContractCompatible()
  if (interrupt) {
    assertCapability(
      contract.capabilities,
      ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY,
      UNSUPPORTED_INTERRUPT_MESSAGE
    )
  }
  if (delivery === 'immediate') {
    assertCapability(
      contract.capabilities,
      ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY,
      UNSUPPORTED_DELIVERY_MODE_MESSAGE
    )
  }
  return { interrupt, delivery, runtimeId: contract.runtimeId }
}

export function buildSendCallOptions(
  dispatchCapability: string | undefined,
  interrupt: true | undefined,
  delivery: SendDeliveryMode | undefined,
  preflightRuntimeId: string | undefined,
  sendParams: Record<string, unknown>
): RuntimeCallOptions | undefined {
  const needsImmediateCap = delivery === 'immediate'
  if (!dispatchCapability && !interrupt && !needsImmediateCap) {
    return undefined
  }
  return {
    ...(dispatchCapability ? { orchestrationCapability: dispatchCapability } : {}),
    ...(interrupt || needsImmediateCap
      ? {
          ...(preflightRuntimeId ? { preflightRuntimeId } : {}),
          requestSelection: {
            paramsForStatus: (status: unknown) => {
              const caps =
                typeof status === 'object' &&
                status !== null &&
                'capabilities' in status &&
                Array.isArray(status.capabilities)
                  ? status.capabilities
                  : []
              if (interrupt) {
                assertCapability(
                  caps,
                  ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY,
                  UNSUPPORTED_INTERRUPT_MESSAGE
                )
              }
              if (needsImmediateCap) {
                assertCapability(
                  caps,
                  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY,
                  UNSUPPORTED_DELIVERY_MODE_MESSAGE
                )
              }
              return sendParams
            }
          }
        }
      : {})
  }
}
