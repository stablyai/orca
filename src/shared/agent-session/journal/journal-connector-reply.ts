import type { ConnectorFailure } from '../../connectors/connector-cloud-contract'
import { isLocalChatAppSource } from '../../connectors/external-conversation-link'
import type { ConnectorWorkLink } from '../../connectors/connector-work-link-contract'

/** How an admitted connector request ended, as the machine that ran it says. */
export const JOURNAL_CONNECTOR_REPLY_OUTCOMES = [
  'answered',
  'quiet',
  'no_answer',
  'interrupted',
  'failed',
  'cancelled',
  'withdrawn',
  'cleared',
  'not_found',
  'unattributed',
  // Taken back by a person's Stop while it waited behind the turn the Stop stopped: that turn's own
  // Stopped notice covers it. Only to a cloud listing replies.stopCovered.
  'stop_covered'
] as const
export type JournalConnectorReplyOutcome = (typeof JOURNAL_CONNECTOR_REPLY_OUTCOMES)[number]

// The prose a row keeps until it is sent: the most any cloud takes (its long-answer cap); one sent
// to a cloud that takes less is cut to that as it goes.
export const JOURNAL_CONNECTOR_REPLY_PROSE_BYTES = 32 * 1024

export type JournalConnectorReplyKey = { account: string; deliveryId: string }

export type JournalConnectorReplyReadOptions = {
  keys?: readonly JournalConnectorReplyKey[]
  unfilledOnly?: true
}

export type JournalConnectorReplyReader = {
  read(
    sessionId?: string,
    options?: JournalConnectorReplyReadOptions
  ): Promise<JournalConnectorReplyRow[]>
}

/** Slack's, Discord's, Teams' and this computer's own chat apps are answered through the outbox; others keep their turn's end. */
export const answersThroughOutbox = (source: string): boolean =>
  source === 'slack' || source === 'discord' || source === 'teams' || isLocalChatAppSource(source)

/** Who may still settle a row: a cut a continuation is owed, and the committed
 *  continuation message that claimed it. A restart cut names a turn or a send; a usage-limit cut
 *  names its turn. */
export type JournalConnectorReplyCut = { turnId: string; kind: 'restart' | 'usage_limit' }

/** The state a fill expects its row in, else it changes nothing: open (no cut, no claim) when
 *  absent; claimed by that message; or owed by that cut and unclaimed. */
export type JournalConnectorReplyExpect = { claimMessageId: string } | { cutTurnId: string }

/** A row's outcome. answerDeliveryId: the earliest admitted delivery of the same turn and
 *  conversation, which keys its answer. */
export type JournalConnectorReplyFill = JournalConnectorReplyKey & {
  expect?: JournalConnectorReplyExpect
  outcome: JournalConnectorReplyOutcome
  answerDeliveryId: string
  turnItemId?: string
  prose?: string
  failure?: ConnectorFailure
  links?: ConnectorWorkLink[]
  /** How long the answered turn ran, on the machine's own clock. */
  tookMs?: number
  /** The answering turn's turn-started `at`, as its conversation was told; absent when unknown. */
  turnStartedAt?: number
  /** A turn done without an answer ran a tool call that may have acted, so its line asks to check. */
  toolsRan?: true
  /** Quiet only because of a saved acknowledgement: one refused since the read owes the notice. */
  acknowledged?: true
}

/** `turnStartedAt` of a fixed line of Orca's own, before any turn: it ends none, and shows as a system note. */
export const SYSTEM_NOTE_TURN = 0

export const isSystemNote = (fill: Pick<JournalConnectorReplyFill, 'turnStartedAt'>): boolean =>
  fill.turnStartedAt === SYSTEM_NOTE_TURN

/** A filled reply written directly into the outbox (e.g. a local connector's worker-report turn end). */
export type JournalConnectorFilledReply = {
  account: string
  deliveryId: string
  conversation: { source: string; externalId: string }
  sessionId: string
  prose: string
  /** How a command Orca ran for a chat app ended, where not well; its line is still the prose. */
  outcome?: 'failed' | 'cancelled'
  filledAt: number
  turnStartedAt?: number
  bindingId?: string
  /** Posts without a sound, in the turn that answers this request (its `answerDeliveryId`). */
  silentFor?: string
}

/** An outbox row not yet accepted by the cloud. */
export type JournalConnectorReplyRow = JournalConnectorReplyKey & {
  conversation: { source: string; externalId: string }
  sessionId: string
  epoch: string
  /** The message that admitted it: a submission's clientMessageId, or a queue card's id. */
  messageId: string
  queued: boolean
  bindingId?: string
  cut?: JournalConnectorReplyCut
  claimMessageId?: string
  /** Unfilled: the usage-limit failure its cut keeps for a close without a continuation. */
  cutFailure?: ConnectorFailure
  /** Its turn ended with no answer and was asked once more; never asked again. */
  emptyRetried?: true
  directedSlack?: true
  /** A reply or leave already handled this delivery, or a reply may already have reached Slack. */
  acknowledged?: true
  /** An earlier turn in this request's retry may have acted. */
  retryToolsRan?: true
  fill?: Omit<JournalConnectorReplyFill, keyof JournalConnectorReplyKey> & {
    filledAt: number
    silentFor?: string
  }
  /** The quiet-marker rule in effect when it was admitted: 'trailing' drops only the trailing
   *  marker. Absent (admitted by an older build): the marker silences the whole reply, except an
   *  owner's own DM. */
  quietRule?: 'trailing'
}

/** An empty turn's rows held for its one retry: its open rows and the rows its continuation
 *  claimed, cut for the retry to claim, and marked retried. */
export type JournalConnectorReplyRetryRows = {
  keys: readonly JournalConnectorReplyKey[]
  claims: readonly string[]
  cut: JournalConnectorReplyCut
  toolsRan?: true
}

/** Update reply evidence for the requests a running turn already took. */
export type JournalConnectorAcknowledgement = {
  sessionId: string
  epoch: string
} & (
  | {
      externalId: string
      turnItemId: string
      openerKeys: readonly JournalConnectorReplyKey[]
      /** A reaction only covers the message it was sent to. */
      messageRef?: string
    }
  | { refused: readonly JournalConnectorReplyKey[] }
)

/** Open rows a cut now owes; a failure (a usage-limit cut's, with its reset) is kept for its close. */
export type JournalConnectorReplyCutRows = {
  keys: readonly JournalConnectorReplyKey[]
  cut: JournalConnectorReplyCut
  failure?: ConnectorFailure
}
