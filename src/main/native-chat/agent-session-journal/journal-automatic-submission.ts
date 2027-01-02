import {
  acpCommandName,
  acpSteerCommandText
} from '#shared/agent-session/requests/acp-command-text'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import type { JournalQueuePicks } from './submissions/journal-domain-submission-consume'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredMessageSteeringInputs } from '../../../shared/agent-session/options/codex-message-compiler'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { JournalCurrentWorkAuthority } from './status/journal-observer-read'
import type { JournalSqlFailure } from './journal-sql-failure'

export type AcpSteerState = {
  mode: 'write' | 'wait' | 'cancel'
  interruptCancels: boolean
  steerCommandOnly?: boolean
  waitCommands?: readonly string[]
  preferMessageId?: string
}

export type AcpCancelSteer = { messageId?: string; automaticMail?: true }

export function acpSteerCardDisposition(
  state: AcpSteerState,
  body: AgentJournalMessageItem
): 'write' | 'wait' | 'cancel' {
  const mail = orchestrationMailNotice(body.from) !== null
  const cancels = !mail && body.from !== undefined && state.interruptCancels
  if (cancels || (state.steerCommandOnly && !acpSteerCommandText(body))) {
    return 'cancel'
  }
  const block =
    !mail && state.waitCommands?.length ? body.blocks.find((b) => b.type === 'text') : null
  const name = block && acpCommandName({ ...body, blocks: [block] })
  return name && state.waitCommands?.includes(name) ? 'wait' : state.mode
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
   *  new message by cancelling its prompt (`steering: 'queue'`); that mail waits for the turn's end.
   *  'urgent': only mail marked so, since Codex is writing its answer. */
  mailJoinsTurn: boolean | 'urgent'
  /** The agent reads a send now with those it has yet to read, so unread sends hold no card. */
  takesSendNow?: true
  /** Model-step queue boundary while background work keeps the running prompt open: `'drain'`
   *  drains non-command follow-ups now; `'hold'` keeps later mail behind them until the step ends. */
  queueBoundary?: 'drain' | 'hold'
  /** Switching is released, so a card's own pick decides its options; unreleased, picks are ignored. */
  cardPicksApply?: true
  /** Switching is released: the chat's agent, and once asked, whether it owes work. */
  picks?: JournalQueuePicks
  acpSteer?: AcpSteerState
}

/** The queued card a host guard passed; a guarded claim takes only this card. */
type JournalAutomaticAdmission = { messageId: string; fingerprint: string }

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
  | { kind: 'cancel-steer'; messageId?: string; automaticMail?: true }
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
