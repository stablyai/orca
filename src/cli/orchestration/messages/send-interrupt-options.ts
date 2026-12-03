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

function assertRequiredCapabilities(
  capabilities: readonly unknown[],
  interrupt: true | undefined,
  immediate: boolean
): void {
  if (interrupt && !capabilities.includes(ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('unsupported_capability', UNSUPPORTED_INTERRUPT_MESSAGE)
  }
  if (immediate && !capabilities.includes(ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('unsupported_capability', UNSUPPORTED_DELIVERY_MODE_MESSAGE)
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
  if (interrupt && rawDelivery === 'immediate') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--delivery immediate cannot be combined with --interrupt.'
    )
  }
  if (!interrupt && rawDelivery !== 'immediate') {
    return { interrupt: undefined, delivery: rawDelivery, runtimeId: undefined }
  }
  const contract = await client.ensureOrchestrationContractCompatible()
  assertRequiredCapabilities(contract.capabilities, interrupt, rawDelivery === 'immediate')
  return { interrupt, delivery: rawDelivery, runtimeId: contract.runtimeId }
}

export function buildSendCallOptions(
  dispatchCapability: string | undefined,
  interrupt: true | undefined,
  delivery: SendDeliveryMode | undefined,
  preflightRuntimeId: string | undefined,
  sendParams: Record<string, unknown>
): RuntimeCallOptions | undefined {
  const immediate = delivery === 'immediate'
  if (!dispatchCapability && !interrupt && !immediate) {
    return undefined
  }
  return {
    ...(dispatchCapability ? { orchestrationCapability: dispatchCapability } : {}),
    ...(interrupt || immediate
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
              assertRequiredCapabilities(caps, interrupt, immediate)
              return sendParams
            }
          }
        }
      : {})
  }
}
