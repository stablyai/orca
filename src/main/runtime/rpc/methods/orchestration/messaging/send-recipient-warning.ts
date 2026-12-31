import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
// A warning a send receipt carries when its mail went somewhere other than asked, or not all of it went.
export type SendRecipientWarning = {
  code:
    | 'legacy_terminal_recipient'
    | 'recipient_run_bound_redirect'
    | 'recipient_unreachable'
    | 'recipient_ambiguous'
    | 'recipient_run_mismatch'
    | 'recipient_delivery_held'
    | 'recipient_delivery_unknown'
    | 'stale_task_id'
    | 'superseded_reply'
    | 'files_not_sent'
    | 'question_link_failed'
    | 'pending_ask'
  recipient: string
  message: string
}

export type SendReceipt = <T extends object>(
  receipt: T
) => T & { warnings?: SendRecipientWarning[] }

/** Adds the send's warnings, as they stand when the receipt is made. */
export function withRecipientWarnings(warnings: SendRecipientWarning[]): SendReceipt {
  return (receipt) =>
    warnings.length > 0
      ? ({ ...receipt, warnings } satisfies AddedReplyField<OrchestrationSendResult, 'warnings'>)
      : receipt
}
