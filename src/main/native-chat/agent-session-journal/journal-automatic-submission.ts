import type { CodexTierTarget } from './queued-messages/queued-message-table'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { JournalQueuePicks } from './journal-domain-submission-consume'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredMessageSteeringInputs } from '../../../shared/agent-session/options/codex-message-compiler'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { JournalCurrentWorkAuthority } from './journal-observer-read'
import type { JournalSqlFailure } from './journal-sql-failure'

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
  /** The second selection may consume only the steer that asked for a speed change. */
  tierAttempt?: JournalAutomaticAdmission & { refused: boolean }
  /** Whether other agents' mail may join a running turn. False where the provider can only take a
   *  new message by cancelling its prompt (`steering: 'queue'`); that mail waits for the turn's end. */
  mailJoinsTurn: boolean
  /** The agent reads a send now with those it has yet to read, so unread sends hold no card. */
  takesSendNow?: true
  /** Model-step queue boundary while background work keeps the running prompt open: `'drain'`
   *  drains non-command follow-ups now; `'hold'` keeps later mail behind them until the step ends. */
  queueBoundary?: 'drain' | 'hold'
  /** The chat's current provider; cards whose saved `optionsAgent` differs drop stale options. */
  provider?: string
  /** Runtime fence of the most recent switch; legacy untagged cards drop stale options once set. */
  providerSwitchedAtFence?: number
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
  | (JournalAutomaticAdmission & {
      kind: 'needs-codex-tier'
      target: CodexTierTarget
      options: AgentSessionExecutionOptions
    })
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
