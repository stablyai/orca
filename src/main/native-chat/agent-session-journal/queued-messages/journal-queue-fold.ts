import type { JournalKeyedMap, JournalKeyedSet } from '../in-memory/journal-keyed-storage'
import type { JournalInputIndexStorage } from '../input-order/journal-index-storage'
import { memoryJournalInputIndexStorage } from '../in-memory/journal-memory-input-index-storage'
import { journalInputOrder } from '../input-order/journal-input-order'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { structuredAgentSessionCommandTurnIdentity } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { readStoredRejectionFact } from '../projection/journal-dispatch-reducer'
import {
  queuedHandOffInDoubt,
  queuedHandOffOutcome
} from '../projection/journal-dispatch-settlement'
import type { JournalDispatchRow, JournalRow } from '../durable-rows/journal-row-schema'
import type { JournalQueueRow, JournalQueuedChange } from './journal-queue-events'
import type { JournalReducerState } from '../projection/journal-reducer'
import {
  foldQueuedHandOffInDoubt,
  placeQueuedHandOffInDoubt
} from '../submissions/journal-submission-fold'
import {
  QUEUED_MESSAGE_HELD_DELIVERY_UNCONFIRMED,
  queuedByPersonInOrca,
  type QueuedMessageRow
} from './queued-message-table'
// Latch handoff outcomes before rewind can retire their rows; requeue only proven-undelivered sends.

export type JournalQueueState = {
  cards: JournalKeyedMap<string, QueuedMessageRow>
  /** Moves with every card change, so a reader's memo recomputes only when it must. */
  returnedCommands: JournalKeyedSet<string>
  revision: number
}

export function createJournalQueueState(
  storage: JournalInputIndexStorage = memoryJournalInputIndexStorage
): JournalQueueState {
  return {
    cards: storage.map('queue.cards'),
    returnedCommands: storage.set('queue.returnedCommands'),
    revision: 0
  }
}

// A waiting recovery copy can carry unconfirmed delivery details without ever having been returned.
export function dispatchedQueueCard(card: QueuedMessageRow, consumedAs: string): QueuedMessageRow {
  const keepNote = card.state === 'returned' || card.returnedRejection?.kind === 'hostRestarted'
  return {
    ...card,
    state: 'dispatched',
    holdReason: null,
    consumedAs,
    returnedReason: keepNote ? card.returnedReason : null,
    returnedRejection: keepNote ? card.returnedRejection : null
  }
}

export function isPersonalQueueSend(
  origin: AgentJournalSubmission['origin'] | null,
  card: Pick<QueuedMessageRow, 'body' | 'unattended'>
): boolean {
  return origin === 'client' && queuedByPersonInOrca(card) && !card.body.command
}

/** Proven non-delivery waits again; uncertainty stays spent; reported command refusals need no returned card. */
export function rejectedCardTransition(
  card: QueuedMessageRow,
  rejected: AgentJournalSubmission,
  commandTurnReported: boolean
): QueuedMessageRow {
  const outcome = queuedHandOffOutcome(rejected)
  const personal =
    isPersonalQueueSend(rejected.origin, card) &&
    rejected.handoverRecorded &&
    rejected.handedOverAt === undefined &&
    rejected.rejection?.kind !== 'cancelled'
  const retry = personal && (card.returnedReason != null || card.returnedRejection != null)
  if (personal && rejected.rejection?.kind === 'hostRestarted') {
    // An interrupted retry of a refusal still needs Send, even after Resume.
    if (retry && card.returnedRejection?.kind !== 'hostRestarted') {
      return { ...card, state: 'returned' }
    }
    return {
      ...card,
      state: 'waiting',
      holdReason: null,
      consumedAs: null,
      returnedReason: rejected.reason,
      returnedRejection: rejected.rejection
    }
  }
  if (outcome === 'waiting' && !retry && rejected.keptAsQueuedMessageId !== card.messageId) {
    return {
      ...card,
      state: 'waiting',
      holdReason: null,
      consumedAs: null,
      returnedReason: null,
      returnedRejection: null
    }
  }
  if (outcome === 'inDoubt') {
    return card
  }
  if (card.body.command && commandTurnReported) {
    return { ...card, state: 'withdrawn' }
  }
  return {
    ...card,
    state: 'returned',
    returnedReason: rejected.reason,
    returnedRejection: rejected.rejection ?? null
  }
}

function commandTurnReported(state: JournalReducerState, clientMessageId: string): boolean {
  return state.items.has(
    agentJournalItemKey(structuredAgentSessionCommandTurnIdentity(clientMessageId))
  )
}

/** Share card classification across replay/import/read; missing handoffs never authorize resending. */
export function queuedCardFromChange(
  state: JournalReducerState,
  messageId: string,
  change: JournalQueuedChange
): QueuedMessageRow {
  const options = readAgentSessionExecutionOptions(change.options)
  const card: QueuedMessageRow = {
    messageId,
    position: change.position,
    body: change.body,
    fingerprint: agentSessionSendBodyFingerprint(state.sessionId, change.body),
    state: 'waiting',
    holdReason: typeof change.holdReason === 'string' ? change.holdReason : null,
    returnedReason: null,
    returnedRejection: null,
    consumedAs: null,
    queuedAt: readQueuedAt(change.queuedAt),
    ...(options ? { options } : {}),
    ...(change.targetSelection ? { targetSelection: change.targetSelection } : {}),
    ...(change.deliveryMode !== undefined ? { deliveryMode: change.deliveryMode } : {}),
    ...(change.unattended !== undefined ? { unattended: change.unattended } : {}),
    ...(typeof change.recovers === 'string' ? { recovers: change.recovers } : {})
  }
  const attempt =
    typeof change.attempt === 'string' && change.attempt.length > 0 ? change.attempt : null
  const submission = attempt === null ? undefined : state.submissions.get(attempt)
  if (submission) {
    return settledHandOff(state, dispatchedQueueCard(card, submission.clientMessageId), submission)
  }
  const { returned } = change
  if (typeof returned === 'object' && returned !== null) {
    const rejection = readStoredRejectionFact(returned.rejection) ?? null
    // Saved independent copies need their own Send; a later consumed attempt keeps its refusal.
    const independent = card.recovers && attempt === null && rejection?.kind === 'unconfirmed'
    return {
      ...card,
      state: independent ? 'waiting' : 'returned',
      holdReason: independent ? QUEUED_MESSAGE_HELD_DELIVERY_UNCONFIRMED : null,
      consumedAs: attempt,
      returnedReason: typeof returned.reason === 'string' ? returned.reason : null,
      returnedRejection: rejection
    }
  }
  if (attempt !== null) {
    return dispatchedQueueCard(card, attempt)
  }
  return card
}

export function foldJournalQueueRow(
  state: JournalReducerState,
  row: JournalRow,
  marker5 = false
): void {
  if (row.kind === 'queue') {
    applyQueueRow(state, row, marker5)
  } else if (row.kind === 'submission') {
    const card =
      typeof row.queuedMessageId === 'string'
        ? state.queue.cards.get(row.queuedMessageId)
        : undefined
    if (card) {
      setCard(state, dispatchedQueueCard(card, row.clientMessageId))
    }
  } else if (row.kind === 'dispatch') {
    const submission = state.submissions.get(row.clientMessageId)
    const card = cardHandedOffAs(state, submission)
    if (card && submission) {
      setCard(state, settledHandOff(state, card, submission))
      settleHandOffInDoubt(state, row.clientMessageId, row, marker5)
    }
  } else if (row.kind === 'item' || row.kind === 'lifecycle-batch') {
    spendReportedCommandCards(state)
  }
}

function applyQueueRow(state: JournalReducerState, row: JournalQueueRow, marker5: boolean): void {
  const { change } = row
  if (change.op === 'queued') {
    const card = queuedCardFromChange(state, row.messageId, change)
    setCard(state, card)
    if (
      change.recovers &&
      state.submissions.get(change.recovers)?.queuedMessageId === row.messageId
    ) {
      settleHandOffInDoubt(state, change.recovers, row, marker5)
    }
    if (card.consumedAs !== null) {
      settleHandOffInDoubt(state, card.consumedAs, row, marker5)
    }
    return
  }
  const card = state.queue.cards.get(row.messageId)
  if (!card) {
    return
  }
  if (change.op === 'edited') {
    const fingerprint = agentSessionSendBodyFingerprint(state.sessionId, change.body)
    setCard(state, { ...card, body: change.body, fingerprint })
  } else if (change.op === 'moved') {
    setCard(state, { ...card, position: change.position })
  } else if (change.op === 'held') {
    setCard(state, card.state === 'waiting' ? { ...card, holdReason: change.holdReason } : card)
  } else if (change.op === 'withdrawn') {
    setCard(state, { ...card, state: 'withdrawn', holdReason: null })
  }
}

/** Late answers from earlier attempts must not move cards already handed off again. */
function cardHandedOffAs(
  state: JournalReducerState,
  submission: AgentJournalSubmission | undefined
): QueuedMessageRow | undefined {
  const card =
    submission?.queuedMessageId === undefined
      ? undefined
      : state.queue.cards.get(submission.queuedMessageId)
  return card?.state === 'dispatched' && card.consumedAs === submission?.clientMessageId
    ? card
    : undefined
}

function settledHandOff(
  state: JournalReducerState,
  card: QueuedMessageRow,
  submission: AgentJournalSubmission
): QueuedMessageRow {
  if (submission.dispatchState !== 'rejected') {
    return card
  }
  const reported = commandTurnReported(state, submission.clientMessageId)
  return rejectedCardTransition(card, submission, reported)
}

/** The card's own hand-off, refused while it may have reached the agent: read as sent
 *  (`foldQueuedHandOffInDoubt`). */
function settleHandOffInDoubt(
  state: JournalReducerState,
  clientMessageId: string,
  row: JournalDispatchRow | JournalQueueRow,
  marker5: boolean
): void {
  const submission = state.submissions.get(clientMessageId)
  if (
    submission &&
    (marker5
      ? submission.dispatchState === 'rejected' && queuedHandOffOutcome(submission) === 'inDoubt'
      : queuedHandOffInDoubt(submission))
  ) {
    if (!marker5) {
      state.inputs.presentations.set(clientMessageId, row)
    }
    placeQueuedHandOffInDoubt(state, submission)
    if (marker5) {
      foldQueuedHandOffInDoubt(submission)
    }
  }
}

// Command turns already show their refusal; returned cards would block following work.
function spendReportedCommandCards(state: JournalReducerState): void {
  for (const id of state.queries.returnedCommandIds(state)) {
    const card = state.queue.cards.get(id)
    if (!card) {
      continue
    }
    if (
      card.state === 'returned' &&
      card.body.command &&
      card.consumedAs !== null &&
      commandTurnReported(state, card.consumedAs)
    ) {
      setCard(state, { ...card, state: 'withdrawn' })
    }
  }
}

function setCard(state: JournalReducerState, card: QueuedMessageRow): void {
  if (state.queue.cards.get(card.messageId) !== card) {
    const prior = state.queue.cards.get(card.messageId)
    state.queue.cards.set(card.messageId, card)
    if (card.state === 'returned' && card.body.command && card.consumedAs !== null) {
      state.queue.returnedCommands.add(card.messageId)
    } else {
      state.queue.returnedCommands.delete(card.messageId)
    }
    state.queue.revision += 1
    journalInputOrder(state).queueChanged(state, prior, card)
  }
}

function readQueuedAt(value: unknown): AgentJournalCursor | null {
  return typeof value === 'object' &&
    value !== null &&
    'epoch' in value &&
    typeof value.epoch === 'string' &&
    'sequence' in value &&
    typeof value.sequence === 'number'
    ? { epoch: value.epoch, sequence: value.sequence }
    : null
}
