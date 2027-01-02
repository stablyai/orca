import {
  readAgentSessionFailureFact,
  type UnreadAgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
// Derive cards from journal rows; read the legacy table only for import. Handoff outcomes return
// refusals, requeue proven non-delivery, and spend uncertain or accepted sends.

export type QueuedMessageState = 'waiting' | 'dispatched' | 'returned' | 'withdrawn'

/** Pre-switch queued cards require explicit Send on the new harness; publish as a plain hold. */
const QUEUED_MESSAGE_HELD_PROVIDER_SWITCH = 'provider_switch' as const

/** Per-card conversion hold; unknown reasons remain held, retired reasons derive from queue pauses. */
export type QueuedMessageHoldReason =
  | typeof QUEUED_MESSAGE_PAUSED_SEND_FAILED
  | typeof QUEUED_MESSAGE_HELD_PROVIDER_SWITCH

/** Edited legacy uncertain deliveries require explicit Send; publish as a plain hold. */
export const QUEUED_MESSAGE_HELD_DELIVERY_UNCONFIRMED = 'delivery_unconfirmed'

/** Only waiting/returned cards count toward Stop, clear, editing and published bounds. */
export function isUnsettledQueuedMessage(row: Pick<QueuedMessageRow, 'state'>): boolean {
  return row.state === 'waiting' || row.state === 'returned'
}

type QueuedMessageAuthor = { unattended?: boolean; body?: AgentJournalMessageItem }

/** Whether an attempt admitted from this selected current card counts as the person's own input. */
export function journalDomainAdmittedPersonal(card: QueuedMessageAuthor): boolean {
  return card.unattended !== true && card.body?.from === undefined
}

/** A person's own text from Orca, whose queue offers them Resume. Mail, internal cards, automation
 *  runs and connector messages have nobody there to press it. */
export function queuedByPersonInOrca(card: QueuedMessageAuthor): boolean {
  return journalDomainAdmittedPersonal(card) && card.body?.origin === undefined
}

/** New work with no agent of its own, as a room's post or mention is: it runs on the saved agent. */
export function queuedForSavedAgent(card: Pick<QueuedMessageRow, 'body' | 'recovers'>): boolean {
  const { from, command, origin } = card.body
  return !from && !command && origin !== 'restart-continuation' && card.recovers === undefined
}

export type QueuedMessageRow = {
  messageId: string
  position: number
  body: AgentJournalMessageItem
  /** Derived from body; never stored. */
  fingerprint: string
  state: QueuedMessageState
  /** Unknown non-null reasons remain plain holds. */
  holdReason: string | null
  returnedReason: string | null
  returnedRejection: UnreadAgentSessionFailureFact | null
  /** Host-only handoff link; clear on proven withdrawal, retain on return. Clients use queuedMessageId. */
  consumedAs: string | null
  recovers?: string
  /** Where the journal stood when it was queued: a Stop's pause holds only cards queued before
   *  it. Null on cards from builds before it was recorded, which read as queued before any Stop. */
  queuedAt: AgentJournalCursor | null
  /** Clock time it was queued; absent on older cards. */
  sentAt?: number
  options?: AgentSessionExecutionOptions
  /** Agent whose execution options were saved in `options`; absent on legacy cards. */
  optionsAgent?: string
  targetSelection?: StructuredAgentSessionTargetSelection
  steerIntoTurnItemId?: string
  /** The sender chose no settings: only while joining a running turn does it take that turn's. */
  steerWithRunningTurnOptions?: true
  /** Nobody chose this message's model: it runs on the chat's at delivery, not the one in `options`. */
  followsChatModel?: true
  deliveryMode?: 'queue' | 'steer'
  /** Absent only on rows admitted before the single-list format. */
  unattended?: boolean
}

export function canRequeue(card: QueuedMessageRow): boolean {
  return (
    card.state === 'returned' ||
    (card.state === 'waiting' && card.holdReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED)
  )
}

export type QueueRequeue = {
  kind: 'queue-requeue'
  messageIds: readonly string[]
  agent: string
  chatModel?: string
  staged?: StructuredAgentSessionTargetSelection
}

/** A Retry keeps the card's own model when the chat has none saved, unless that model was refused. */
export function retryFollowsChatModel(
  card: Pick<QueuedMessageRow, 'returnedRejection'>,
  chatModel: string | undefined
): boolean {
  return (
    Boolean(chatModel) ||
    readAgentSessionFailureFact(card.returnedRejection)?.kind === 'modelUnavailable'
  )
}

export function requeuedCard(
  card: QueuedMessageRow,
  { agent, chatModel, staged }: Pick<QueueRequeue, 'agent' | 'chatModel' | 'staged'>
): QueuedMessageRow {
  const pick = card.body.command ? undefined : (staged ?? card.targetSelection)
  return {
    ...card,
    state: 'waiting',
    consumedAs: null,
    holdReason: null,
    returnedReason: null,
    returnedRejection: null,
    deliveryMode: 'queue',
    steerIntoTurnItemId: undefined,
    steerWithRunningTurnOptions: undefined,
    ...(retryFollowsChatModel(card, chatModel) ? { followsChatModel: true as const } : {}),
    ...(pick?.agent === agent && pick.options
      ? { options: pick.options, optionsAgent: agent }
      : {}),
    targetSelection: pick?.agent === agent ? undefined : pick
  }
}
