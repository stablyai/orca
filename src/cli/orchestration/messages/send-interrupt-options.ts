import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import { formatAgentFieldsText } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'
import type { SendInterruptStatus } from '../../../shared/rpc-contract/orchestration/orchestration-params'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import {
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalStringFlag } from '../../arguments/flags'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'

export type SendDeliveryMode = 'queue' | 'immediate'

function assertImmediateDeliveryCapability(capabilities: readonly unknown[]): void {
  if (!capabilities.includes(ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'unsupported_capability',
      "This Orca doesn't support orchestration send --delivery immediate yet."
    )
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
  const delivery = getOptionalStringFlag(flags, 'delivery')
  if (delivery !== undefined && delivery !== 'queue' && delivery !== 'immediate') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid --delivery value "${delivery}". Expected "queue" or "immediate".`
    )
  }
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
  if (delivery === 'immediate') {
    assertImmediateDeliveryCapability(contract.capabilities)
  }
  return { interrupt, delivery, runtimeId: contract.runtimeId }
}

export function buildSendCallOptions(
  dispatchCapability: string | undefined,
  interrupt: true | undefined,
  delivery: SendDeliveryMode | undefined,
  interruptRuntimeId: string | undefined,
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
              if (immediate) {
                assertImmediateDeliveryCapability(caps)
                return sendParams
              }
              if (caps.includes(ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY)) {
                return sendParams
              }
              const { interrupt: _interrupt, ...plainSend } = sendParams
              return plainSend
            }
          }
        }
      : {})
  }
}

export function formatSendAgentReceipt({
  interrupt,
  next,
  ...fields
}: Record<string, unknown> & { interrupt?: SendInterruptStatus; next?: string }): string {
  const summary = formatAgentFieldsText(fields)
  return withReceiptNext(
    interrupt
      ? `${summary}\ninterrupt: ${escapeTerminalControlCharacters(interrupt, true)}`
      : summary,
    { next }
  )
}

export function formatWorkerVerificationFailure(
  verification: OrchestrationSendResult['verification']
): string | undefined {
  if (verification?.status !== 'failed') {
    return undefined
  }
  const exit =
    verification.exitCode === null ? 'exit status unavailable' : `exit ${verification.exitCode}`
  const output = escapeTerminalControlCharacters(verification.outputTail)
  return [`Verification failed (${exit}).`, output].filter(Boolean).join('\n')
}

export function formatFullWorkerVerification(
  verification: OrchestrationSendResult['verification']
): string | undefined {
  return (
    formatWorkerVerificationFailure(verification) ??
    (verification && `Verification: ${verification.status}`)
  )
}
