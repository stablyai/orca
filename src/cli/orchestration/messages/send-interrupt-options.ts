import { formatAgentFieldsText } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'
import type { WorkerFollowUpReceipt } from '../workers/worker-start-agent-view'
import type { SendInterruptStatus } from '../../../shared/rpc-contract/orchestration/orchestration-params'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import { ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeClient } from '../../runtime/client'
import type { RuntimeCallOptions } from '../../runtime/connection/types'

export async function resolveSendInterruptFlag(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<{ interrupt: true | undefined; runtimeId: string | undefined }> {
  if (flags.get('interrupt') !== true) {
    return { interrupt: undefined, runtimeId: undefined }
  }
  const contract = await client.ensureOrchestrationContractCompatible()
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

export type OrchestrationSendResult = {
  next?: string
  interrupt?: SendInterruptStatus
  verification?:
    | { status: 'passed' | 'failed'; exitCode: number | null; outputTail: string }
    | { status: 'skipped' }
} & (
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
