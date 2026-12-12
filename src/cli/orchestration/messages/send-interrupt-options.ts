import { formatAgentFieldsText } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'
import type { WorkerFollowUpReceipt } from '../workers/worker-start-agent-view'
import {
  requireItemChatArgumentError,
  type SendInterruptStatus
} from '../../../shared/rpc-contract/orchestration/orchestration-params'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import {
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REQUIRE_ITEM_CHAT_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalStringFlag } from '../../arguments/flags'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'

export function readRequireItemChat(
  flags: Map<string, string | boolean>,
  params: Parameters<typeof requireItemChatArgumentError>[0]
): boolean {
  if (!flags.has('require-item-chat')) {
    return false
  }
  if (flags.get('require-item-chat') !== true) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--require-item-chat is a switch. No message was sent.'
    )
  }
  const error = requireItemChatArgumentError({
    ...params,
    item: getOptionalStringFlag(flags, 'item')
  })
  if (error) {
    throw new RuntimeClientError('invalid_argument', error)
  }
  return true
}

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
  sendParams: Record<string, unknown>,
  requireItemChat = false
): RuntimeCallOptions | undefined {
  const immediate = delivery === 'immediate'
  if (!dispatchCapability && !interrupt && !immediate && !requireItemChat) {
    return undefined
  }
  return {
    ...(dispatchCapability ? { orchestrationCapability: dispatchCapability } : {}),
    ...(interrupt || immediate || requireItemChat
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
              if (
                requireItemChat &&
                !caps.includes(ORCHESTRATION_REQUIRE_ITEM_CHAT_RUNTIME_CAPABILITY)
              ) {
                throw new RuntimeClientError(
                  'unsupported_capability',
                  "This Orca doesn't support orchestration send --require-item-chat. No message was sent."
                )
              }
              if (immediate) {
                assertImmediateDeliveryCapability(caps)
                return sendParams
              }
              if (
                !interrupt ||
                caps.includes(ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY)
              ) {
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

type LifecycleSendResult =
  | {
      action: 'completed' | 'failed'
      authority?: 'run_home' | 'worker_server_legacy'
      autoReleaseAt?: string
    }
  | { action: 'settled'; outcome: 'succeeded' | 'failed'; duplicate?: boolean }
  | { action: 'rejected'; code: string; reason: string }

type SendRecipientWarning = {
  code: string
  recipient: string
  message: string
}

type SendForQuestionReceipt = { question: string; linked: boolean; why?: string }

export type OrchestrationSendResult = { next?: string; interrupt?: SendInterruptStatus } & (
  | {
      message: { id: string; run_id?: string }
      lifecycle?: LifecycleSendResult
      forQuestion?: SendForQuestionReceipt
      warnings?: SendRecipientWarning[]
    }
  | {
      messages: { id: string }[]
      recipients: number
      warnings?: SendRecipientWarning[]
    }
  | (WorkerFollowUpReceipt & { warnings?: SendRecipientWarning[] })
  | {
      relay: {
        messageId: string
        sequence: number
        dispatchId: string
        destination?: 'run_home' | 'worker'
        accepted: true
      }
      lifecycle?: LifecycleSendResult
      forQuestion?: SendForQuestionReceipt
      warnings?: SendRecipientWarning[]
    }
  | { recorded: { item: number; bot: string }; warnings?: SendRecipientWarning[] }
  | {
      recorded: {
        taskId: string
        dispatchId: string
        progressNote: string
        progressUpdatedAt?: string
      }
      warnings?: SendRecipientWarning[]
    }
)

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
