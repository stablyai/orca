import { formatAgentFieldsText } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'
import type { WorkerFollowUpReceipt } from '../workers/worker-start-agent-view'
import type { SendInterruptStatus } from '../../../shared/rpc-contract/orchestration/orchestration-params'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import {
  ORCHESTRATION_REPORT_PURPOSE_CAPABILITY,
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalStringFlag, getPresentStringFlag } from '../../arguments/flags'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'

function assertPurposeCapability(capabilities: readonly unknown[]): void {
  if (!capabilities.includes(ORCHESTRATION_REPORT_PURPOSE_CAPABILITY)) {
    throw new RuntimeClientError(
      'unsupported_capability',
      'This Orca cannot hold coordinator reports. No message was sent.'
    )
  }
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

export async function resolveMessageOptions(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<{
  purpose: 'report' | 'act' | undefined
  interrupt: true | undefined
  delivery: SendDeliveryMode | undefined
  runtimeId: string | undefined
}> {
  const purpose = getPresentStringFlag(flags, 'purpose')
  if (purpose !== undefined && purpose !== 'report' && purpose !== 'act') {
    throw new RuntimeClientError('invalid_argument', 'Expected --purpose report or act.')
  }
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
  if (!purpose && !interrupt && delivery !== 'immediate') {
    return { purpose, interrupt, delivery, runtimeId: undefined }
  }
  const contract = await client.ensureOrchestrationContractCompatible()
  if (purpose) {
    assertPurposeCapability(contract.capabilities)
  }
  if (delivery === 'immediate') {
    assertImmediateDeliveryCapability(contract.capabilities)
  }
  return { purpose, interrupt, delivery, runtimeId: contract.runtimeId }
}

export function buildMessageCallOptions(
  params: Record<string, unknown>,
  runtimeId: string | undefined,
  dispatchCapability?: string
): RuntimeCallOptions | undefined {
  const { purpose, interrupt, delivery } = params
  const immediate = delivery === 'immediate'
  const capability = dispatchCapability
    ? { orchestrationCapability: dispatchCapability }
    : undefined
  if (!purpose && !interrupt && !immediate) {
    return capability
  }
  return {
    ...capability,
    preflightRuntimeId: runtimeId,
    requestSelection: {
      paramsForStatus: (status: unknown) => {
        const caps =
          typeof status === 'object' &&
          status !== null &&
          'capabilities' in status &&
          Array.isArray(status.capabilities)
            ? status.capabilities
            : []
        if (purpose) {
          assertPurposeCapability(caps)
        }
        if (immediate) {
          assertImmediateDeliveryCapability(caps)
        }
        if (
          interrupt &&
          !caps.includes(ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY)
        ) {
          const { interrupt: _interrupt, ...plainSend } = params
          return plainSend
        }
        return params
      }
    }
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

export function heldGroupReports(messages: { id: string; held?: boolean; dueAt?: string }[]) {
  const heldReports = messages.flatMap(({ id, held, dueAt }) =>
    held ? [{ messageId: id, dueAt }] : []
  )
  return heldReports.length ? { heldReports } : {}
}

export type OrchestrationSendResult = { next?: string; interrupt?: SendInterruptStatus } & (
  | {
      message: { id: string; run_id?: string; held?: boolean; dueAt?: string }
      lifecycle?: LifecycleSendResult
      forQuestion?: SendForQuestionReceipt
      warnings?: SendRecipientWarning[]
    }
  | {
      messages: { id: string; held?: boolean; dueAt?: string }[]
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
