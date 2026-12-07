// A person's rejected message kept in the queue as a returned card, so it waits for an explicit
// Send instead of being lost: a failed start's, and a send paused after the agent's sign-in changed.
import type Database from '../../sqlite/sync-database'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ResolveDispatchInput } from './journal-store-contracts'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  readJournalDomainSubmissionAttempt,
  readJournalDomainSubmissionBody
} from './journal-domain-submission-records'
import { insertJournalDomainQueueRow, journalDomainQueueRow } from './journal-domain-queue-rows'
import { appendJournalSqlEvent } from './journal-sql-event-tail'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

type RejectedDispatch = Pick<
  Extract<ResolveDispatchInput, { state: 'rejected' }>,
  'clientMessageId' | 'reason' | 'rejection'
>

/** The paused send's card keeps no reply-outbox key and no claim on a cut: its requests already
 *  closed with their outcome, so a later Retry answers in the chat only, never as the thread's
 *  continuation (chatTurnFacts reads a running turn's claim as the conversation's). */
function pausedCardBody(body: AgentJournalMessageItem): AgentJournalMessageItem {
  const { connectorDelivery: _answered, connectorClaim: _continued, ...rest } = body
  return rest
}

/** A paused send's card forgets the model and effort it asked for: Retry runs on what the person
 *  picks in the chat since, or on the model the chat still owes, never on the refused one again. */
function cardOptions(
  options: QueuedMessageRow['options'],
  shape: 'as-sent' | 'paused'
): { options?: NonNullable<QueuedMessageRow['options']> } {
  if (!options) {
    return {}
  }
  if (shape === 'as-sent') {
    return { options }
  }
  const { model: _model, effort: _effort, ...rest } = options
  return Object.keys(rest).length ? { options: rest } : {}
}

/** A paused card's pick keeps its agent and permission mode, not the refused model and effort. */
function pausedSelection(
  selection: QueuedMessageRow['targetSelection']
): QueuedMessageRow['targetSelection'] {
  if (!selection?.options) {
    return selection
  }
  const { model: _model, effort: _effort, ...options } = selection.options
  // Kept even when empty: an empty pick runs with no options, a missing one falls back to the card's.
  return { ...selection, options }
}

/** A queued card a paused send consumed, kept the same way as a paused direct send's. */
export function pausedConsumedCard(
  sessionId: string,
  card: QueuedMessageRow,
  send: { rejection?: { kind: string } }
): QueuedMessageRow {
  if (send.rejection?.kind !== 'selectionUnavailableAfterSignInChange') {
    return card
  }
  const { options: _asked, targetSelection, ...rest } = card
  const body = pausedCardBody(card.body)
  const selection = pausedSelection(targetSelection)
  return {
    ...rest,
    ...cardOptions(card.options ?? undefined, 'paused'),
    ...(selection ? { targetSelection: selection } : {}),
    body,
    fingerprint: agentSessionSendBodyFingerprint(sessionId, body)
  }
}

/**
 * Inserts the returned card for a rejected person's message: a plain message (no command), outside
 * any queued family, not already a card. `cursorSequence` is the chat's last sequence; the card's
 * event takes the next one. Null when the send does not qualify.
 */
export function keepRejectedSendAsReturnedCard(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  dispatch: RejectedDispatch,
  input: { position: number; cursorSequence: number; fence: number; savedAt: number },
  shape: 'as-sent' | 'paused' = 'as-sent'
): { card: QueuedMessageRow; sequence: number } | null {
  const attempt = readJournalDomainSubmissionAttempt(db, target, dispatch.clientMessageId)
  const body = attempt && readJournalDomainSubmissionBody(db, target, dispatch.clientMessageId)
  const personal =
    attempt &&
    (attempt.admission.sourceKind === 'user' ||
      (attempt.admission.sourceKind === null && attempt.admission.origin === 'client'))
  if (
    !attempt ||
    !personal ||
    attempt.admission.familyId !== null ||
    body?.kind !== 'message' ||
    body.command ||
    journalDomainQueueRow(db, target, dispatch.clientMessageId)
  ) {
    return null
  }
  const kept = shape === 'paused' ? pausedCardBody(body) : body
  const pick = attempt.submission.targetSelection
  const selection = shape === 'paused' ? pausedSelection(pick) : pick
  const own = cardOptions(attempt.admission.options ?? undefined, shape)
  const handle = attempt.admission.providerHandle
  const handleAgent = handle ? (handle.kind === 'opaque' ? handle.agent : handle.kind) : undefined
  const card = {
    messageId: dispatch.clientMessageId,
    body: kept,
    position: input.position,
    fingerprint: agentSessionSendBodyFingerprint(target.sessionId, kept),
    state: 'returned' as const,
    holdReason: null,
    returnedReason: dispatch.reason,
    returnedRejection: dispatch.rejection,
    consumedAs: null,
    queuedAt: { epoch: target.epoch, sequence: attempt.submission.acceptedSequence ?? 0 },
    deliveryMode: 'queue' as const,
    unattended: !attempt.admittedPersonal,
    // A pick with options of its own carries the turn's options; the send's own are then not kept.
    ...(!(pick?.options && Object.keys(pick.options).length > 0) && own.options
      ? { ...own, ...(handleAgent ? { optionsAgent: handleAgent } : {}) }
      : {}),
    ...(selection ? { targetSelection: selection } : {})
  }
  insertJournalDomainQueueRow(db, target, card)
  const sequence = input.cursorSequence + 1
  appendJournalSqlEvent(
    db,
    target,
    sequence,
    input.savedAt,
    { items: [], submissions: [], cards: [card.messageId] },
    { fence: input.fence, observedAt: input.savedAt }
  )
  return { card, sequence }
}
