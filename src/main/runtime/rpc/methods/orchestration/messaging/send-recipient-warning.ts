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
    | 'pending_question'
  recipient: string
  message: string
  pendingQuestionId?: string
}
