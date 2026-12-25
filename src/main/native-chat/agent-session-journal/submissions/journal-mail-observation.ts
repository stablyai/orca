import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

export type StructuredSendAnswer =
  /** Still the chat's to hand over: a card waiting, paused or returned, or a handoff not yet answered.
   *  `handingOver`: a dispatch still pending after its handover was recorded, with no provider
   *  answer; not proof the agent received it. */
  | { kind: 'waiting'; handingOver?: true }
  /** Its card was deleted before handover. */
  | { kind: 'withdrawn' }
  | { kind: 'accepted' }
  /** Sent at once and proven never delivered. `cancelled`: someone stopped it on purpose.
   *  `recovered`: a different turn was handed over and accepted, or the context cleared, after it settled.
   *  `retryable`: true after a transient start/transport failure, false when the agent cannot start. */
  | { kind: 'rejected'; cancelled: boolean; recovered: boolean; retryable?: boolean }
  /** It may have reached the agent: admitted, with nothing left to say whether it did. */
  | { kind: 'unknown' }
  /** Refused before admission; its id would replay that refusal. */
  | { kind: 'refused' }
  /** A complete read, receipts included, proves it was never admitted. */
  | { kind: 'absent' }
  | { kind: 'unreadable' }

export type JournalMailAttempt = {
  mailbox_handle: string
  message_id: string
  session_id: string
  operation_id: string
}

export type JournalMailObservation = {
  epoch: string
  state: StructuredSendAnswer
  body: AgentJournalMessageItem | null
  withdrawal: 'system' | 'person' | 'unknown'
  handedOverAt?: number
  /** Accepted into a turn that ended before the agent read it. */
  notAnswered?: true
}
