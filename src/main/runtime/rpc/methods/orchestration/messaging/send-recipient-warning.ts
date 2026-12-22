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
  recipient: string
  message: string
}

export type SendReceipt = (<T extends object>(
  receipt: T
) => T & { warnings?: SendRecipientWarning[] }) & {
  /** The Dispatch a redirect warning names; reread on access, as warnings may arrive after creation. */
  readonly redirectedDispatchId?: string
}

/** The Dispatch a send or reply was addressed to, when routing redirected it to the Run its assignee coordinates. */
export function redirectedFromDispatchId(
  warning: SendRecipientWarning | undefined
): string | undefined {
  return warning?.code === 'recipient_run_bound_redirect' &&
    warning.recipient.startsWith('dispatch:')
    ? warning.recipient.slice('dispatch:'.length)
    : undefined
}

/** Adds the send's warnings, as they stand when the receipt is made. */
export function withRecipientWarnings(warnings: SendRecipientWarning[]): SendReceipt {
  const receipt: SendReceipt = (receipt) =>
    warnings.length > 0 ? { ...receipt, warnings } : receipt
  Object.defineProperty(receipt, 'redirectedDispatchId', {
    get: () => warnings.map(redirectedFromDispatchId).find((id) => id !== undefined)
  })
  return receipt
}
