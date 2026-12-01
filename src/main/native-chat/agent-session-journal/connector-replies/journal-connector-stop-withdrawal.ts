// A send a person's Stop or close took back reads as stopped in its conversation, never as failed.
// Decided in the transaction that saves the rejection: the chat keeps only its latest Stop, so a
// later Stop would hide the one that took the send back. A connector's message still waiting behind
// the stopped turn is stopped with it: its card leaves the queue, and its thread hears that turn's
// one Stopped notice. Messages typed in Orca own no connector rows, so their cards stay paused.
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalConnectorDelivery } from '../../../../shared/agent-session/journal/agent-journal-bot-message-fields'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentTurnVerdict } from '../../../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import { rejectedCardTransition } from '../queued-messages/journal-queue-fold'
import type { JournalLatestStop } from '../context-epochs/journal-stop-turn-end'
import { personStopTookBack, stopMayHaveRejected } from './journal-connector-stop-rule'
import { withdrawJournalConnectorReplies } from './journal-connector-replies'
import { readJournalDomainSubmissionAttempt } from '../journal-domain-submission-records'
import {
  journalDomainQueueRow,
  replaceJournalDomainQueueRow,
  type JournalDomainQueueRow
} from '../journal-domain-queue-rows'
import { readJournalDomainVisibleItem } from '../journal-domain-visible-item'
import { readJournalStoredItem } from '../journal-stored-output-rows'

type Target = { sessionId: string; epoch: string }

// Whether any of these messages admitted or claimed an unanswered connector row. Index-backed,
// so its cost never grows with the chat's backlog.
function ownsOpenReplies(db: Database.Database, target: Target, ids: readonly string[]): boolean {
  const owns = db.prepare(`SELECT 1 FROM journal_connector_replies
    WHERE session_id=? AND epoch=? AND message_id=? AND outcome IS NULL LIMIT 1`)
  const claims = db.prepare(`SELECT 1 FROM journal_connector_replies
    WHERE claim_message_id=? AND session_id=? AND epoch=? AND outcome IS NULL LIMIT 1`)
  return ids.some(
    (id) =>
      owns.get(target.sessionId, target.epoch, id) !== undefined ||
      claims.get(id, target.sessionId, target.epoch) !== undefined
  )
}

// A card that is waiting or returned can still run, and its answer goes to the same rows.
function cardStillRuns(db: Database.Database, target: Target, send: AgentJournalSubmission) {
  return [send.queuedMessageId, send.keptAsQueuedMessageId, send.clientMessageId].some((id) => {
    const state = id === undefined ? undefined : journalDomainQueueRow(db, target, id)?.card.state
    return state === 'waiting' || state === 'returned'
  })
}

function savedStop(db: Database.Database, target: Target): JournalLatestStop | null {
  const row = db
    .prepare(`SELECT queue_latest_stop_json FROM journal_chat_state
    WHERE session_id=? AND epoch=?`)
    .get(target.sessionId, target.epoch)
  return row?.queue_latest_stop_json == null ? null : JSON.parse(String(row.queue_latest_stop_json))
}

// A queued send's row may name its card rather than the send.
const rowIdsOf = (send: AgentJournalSubmission) => [
  send.clientMessageId,
  ...(send.queuedMessageId ? [send.queuedMessageId] : [])
]

// Whether a connector delivery admitted this message (not a continuation's claim): a card typed in
// Orca has none.
function admittedReplies(db: Database.Database, target: Target, messageId: string): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM journal_connector_replies
    WHERE session_id=? AND epoch=? AND message_id=? AND outcome IS NULL LIMIT 1`)
      .get(target.sessionId, target.epoch, messageId) !== undefined
  )
}

/** The deliveries the turn the saved person's Stop stopped tells its end under, one per
 *  conversation: its opener's (a continuation's: the cut deliveries it claimed first), as its fill
 *  keys them. None when the Stop named no turn, or that turn ended on its own or only to take a
 *  steered message: no stopped notice of its own covers anything then. */
function stoppedTurnAnswers(
  db: Database.Database,
  target: Target
): AgentJournalConnectorDelivery[] {
  const stop = savedStop(db, target)?.event
  const row =
    stop?.reason === 'user-stop' && stop.turnId !== undefined
      ? db
          .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_named_turn
    WHERE session_id=? AND epoch=? AND turn_id=? AND hidden=0 AND turn_marker=1
    ORDER BY sequence DESC LIMIT 1`)
          .get(target.sessionId, target.epoch, stop.turnId)
      : undefined
  const turn = row
    ? readAgentJournalTurn(
        readJournalStoredItem(db, [target.sessionId, target.epoch], row.payload_json).body
      )
    : null
  const verdict =
    turn && agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) })
  const stopped =
    turn?.steered !== true &&
    (verdict === null || verdict === 'cancellation' || verdict === 'interruption')
  const opener =
    turn?.userItemId && stopped ? readJournalDomainVisibleItem(db, target, turn.userItemId) : null
  const body = opener && opener.body.kind === 'message' ? opener.body : null
  const heads = new Map<string, AgentJournalConnectorDelivery>()
  for (const stamp of [
    ...(body?.connectorClaim?.origin ?? []),
    ...(body?.connectorDelivery ? [body.connectorDelivery] : [])
  ]) {
    const key = JSON.stringify([
      stamp.account,
      stamp.conversation.source,
      stamp.conversation.externalId
    ])
    if (!heads.has(key)) {
      heads.set(key, stamp)
    }
  }
  return [...heads.values()]
}

const withdrawnCard = (card: QueuedMessageRow): QueuedMessageRow => ({
  ...card,
  state: 'withdrawn',
  holdReason: null
})

/** What a rejected send's card becomes (rejectedCardTransition), except that a connector's card
 *  whose send the saved person's Stop took back leaves the queue instead of waiting again;
 *  withdrawStopRejectedConnectorReplies then tells its rows. */
export function stopRejectedCard(
  db: Database.Database,
  target: Target,
  card: QueuedMessageRow,
  send: AgentJournalSubmission,
  commandTurnReported: boolean
): QueuedMessageRow {
  const settled = rejectedCardTransition(card, send, commandTurnReported)
  const stop = savedStop(db, target)?.event ?? null
  return settled.state === 'waiting' &&
    stop?.reason === 'user-stop' &&
    admittedReplies(db, target, settled.messageId) &&
    personStopTookBack(send, stop)
    ? withdrawnCard(settled)
    : settled
}

/** Withdraws the rows of each send the saved person's Stop took back, once the rejection and any
 *  card it returned are saved. */
function withdrawTakenBack(
  db: Database.Database,
  target: Target,
  send: AgentJournalSubmission,
  savedAt: number
): void {
  const ids = rowIdsOf(send)
  if (
    ownsOpenReplies(db, target, ids) &&
    !cardStillRuns(db, target, send) &&
    personStopTookBack(send, savedStop(db, target)?.event ?? null)
  ) {
    withdrawJournalConnectorReplies(db, target, ids, savedAt, stoppedTurnAnswers(db, target))
  }
}

/** In the transaction that just saved a send's rejection. */
export function withdrawStopRejectedConnectorReplies(
  db: Database.Database,
  target: Target,
  send: AgentJournalSubmission,
  savedAt: number
): void {
  if (send.dispatchState === 'rejected' && stopMayHaveRejected(send)) {
    withdrawTakenBack(db, target, send, savedAt)
  }
}

/** In a Stop's acceptance, after the Stop is saved: the queued sends it withdrew were saved before
 *  it. A person's Stop (not a close, whose held cards run later) takes every connector card still
 *  waiting out of the queue, the cards of those sends included. Returns the cards it took. */
export function withdrawStopTakenBackReplies(
  db: Database.Database,
  target: Target,
  messageIds: readonly string[],
  savedAt: number
): QueuedMessageRow[] {
  const cards: QueuedMessageRow[] = []
  if (savedStop(db, target)?.event.reason === 'user-stop') {
    const answers = stoppedTurnAnswers(db, target)
    for (const queued of waitingConnectorCards(db, target)) {
      const card = withdrawnCard(queued.card)
      replaceJournalDomainQueueRow(db, target, queued, card)
      withdrawJournalConnectorReplies(db, target, [card.messageId], savedAt, answers)
      cards.push(card)
    }
  }
  for (const messageId of messageIds) {
    const send = readJournalDomainSubmissionAttempt(db, target, messageId, false)?.submission
    if (send && stopMayHaveRejected(send)) {
      withdrawTakenBack(db, target, send, savedAt)
    }
  }
  return cards
}

// A connector's card still waiting, through the open rows' index: its cost never grows with the
// chat's backlog.
function waitingConnectorCards(db: Database.Database, target: Target): JournalDomainQueueRow[] {
  return db
    .prepare(`SELECT DISTINCT message_id FROM journal_connector_replies
    WHERE session_id=? AND epoch=? AND outcome IS NULL`)
    .all(target.sessionId, target.epoch)
    .flatMap((row) => {
      const queued = journalDomainQueueRow(db, target, String(row.message_id))
      return queued?.card.state === 'waiting' ? [queued] : []
    })
}
