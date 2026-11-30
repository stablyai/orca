import type { WorkerInterruptReceipt } from '../../../shared/orchestration/workers/worker-interrupt-send'
import type { WorkerFollowUpReceipt } from '../workers/worker-start-agent-view'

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

export type OrchestrationSendResult = { next?: string; interrupt?: WorkerInterruptReceipt } & (
  | {
      message: { id: string; run_id?: string }
      lifecycle?: LifecycleSendResult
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
      warnings?: SendRecipientWarning[]
    }
  | { recorded: { item: number; bot: string }; warnings?: SendRecipientWarning[] }
)

type SendFields = {
  messageId?: string
  recordedOnItem?: number
  messageIds?: string[]
  recipients?: number
  dispatchId?: string
  queuedFor?: 'run_home' | 'worker'
  lifecycle?: string
  autoReleaseAt?: string
  interrupt?: WorkerInterruptReceipt
  warnings?: string[]
  next?: string
}

// The message row echoes what the caller just sent; only its id is new.
export function sendFields(
  value: Exclude<OrchestrationSendResult, { delivery: string }>
): SendFields {
  const lifecycle = 'lifecycle' in value ? value.lifecycle : undefined
  const common = {
    lifecycle: lifecycle?.action,
    autoReleaseAt: lifecycle && 'autoReleaseAt' in lifecycle ? lifecycle.autoReleaseAt : undefined,
    interrupt: value.interrupt,
    warnings: value.warnings?.length ? value.warnings.map((warning) => warning.message) : undefined,
    next: value.next
  }
  if ('message' in value) {
    return { messageId: value.message.id, ...common }
  }
  if ('recorded' in value) {
    return { recordedOnItem: value.recorded.item, ...common }
  }
  if ('relay' in value) {
    return {
      messageId: value.relay.messageId,
      dispatchId: value.relay.dispatchId,
      queuedFor: value.relay.destination ?? 'run_home',
      ...common
    }
  }
  return {
    messageIds: value.messages.map((message) => message.id),
    recipients: value.recipients,
    ...common
  }
}
