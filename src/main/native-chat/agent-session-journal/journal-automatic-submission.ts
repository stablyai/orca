import type { JournalQueuePicks } from './journal-domain-submission-consume'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import type { AgentSessionJournalPosition } from '../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredMessageSteeringInputs } from '../../../shared/agent-session/options/codex-message-compiler'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { JournalCurrentWorkAuthority } from './journal-observer-read'
import type { JournalSqlFailure } from './journal-sql-failure'

/** External conversation binding facts captured from the host for audience-matched mail steering. */
export type JournalConversationBinding = {
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'sessionId' | 'bot'>
  /** True while a live connector delivery or mirrored owner message owns the running turn. */
  deliveredOrMirrored: boolean
}

/** Only external owner observations cross the port; SQL derives work and card eligibility. */
export type JournalAutomaticSelection = {
  authority: JournalCurrentWorkAuthority
  child: {
    fence: number
    acquisitionGeneration: string | null
    ready: boolean
    closing: boolean
    stopping: boolean
  } | null
  steering: StructuredMessageSteeringInputs
  /** Whether other agents' mail may join a running turn. False where the provider can only take a
   *  new message by cancelling its prompt (`steering: 'queue'`); that mail waits for the turn's end. */
  mailJoinsTurn: boolean
  /** Present for thread-linked chats so mid-turn mail only joins its own audience. */
  conversationBinding?: JournalConversationBinding
  /** Journal cursor of the most recent harness switch; cards queued earlier drop stale provider options. */
  ignoreCardOptionsBefore?: AgentSessionJournalPosition
  /** Switching is released, so a card's own pick decides its options; unreleased, picks are ignored. */
  cardPicksApply?: true
  /** Switching is released: the chat's agent, and once asked, whether it owes work. */
  picks?: JournalQueuePicks
}

/** The queued card a host guard passed; a guarded claim takes only this card. */
export type JournalAutomaticAdmission = { messageId: string; fingerprint: string }

/** A host's guard on the card a claim would take, asked within the claim's lane; false refuses it. */
export type JournalAutomaticAdmit = (
  card: Extract<JournalAutomaticSubmissionResult, { kind: 'needs-admission' }>
) => boolean

export type JournalAutomaticSubmissionFacts = {
  selectionNow: number
  selection: JournalAutomaticSelection
  /** Present when the host guards each card: the card it passed, or null before any. */
  admitted?: JournalAutomaticAdmission | null
}

export type JournalAutomaticSubmissionResult =
  | { kind: 'waiting' }
  | { kind: 'needs-custody'; source: AgentMessageSource }
  | { kind: 'needs-owed-work' }
  | { kind: 'withdrawn'; messageId: string }
  /** The claim would take a card the host's guard has not passed, or refused. */
  | {
      kind: 'needs-admission'
      messageId: string
      fingerprint: string
      body: AgentJournalMessageItem
      targetSelection?: StructuredAgentSessionTargetSelection
    }
  | {
      kind: 'claimed'
      messageId: string
      clientMessageId: string
      body: AgentJournalMessageItem
      /** Handed into the running turn rather than opening one. */
      steer: boolean
      /** The agent picked for this card; the host switches to it before handing the send over. */
      targetSelection?: StructuredAgentSessionTargetSelection
    }
  | { kind: 'failed'; messageId: string; failure: JournalSqlFailure }
