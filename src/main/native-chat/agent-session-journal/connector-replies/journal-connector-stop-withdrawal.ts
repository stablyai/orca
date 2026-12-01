// A send a person's Stop or close took back reads as stopped in its conversation, never as failed.
// Decided in the transaction that saves the rejection: the chat keeps only its latest Stop, so a
// later Stop would hide the one that took the send back. Where the connector's cloud takes it (the
// Stop marked the open rows, stop_covers_at), a connector's message still waiting behind the stopped
// turn is stopped with it: its card leaves the queue, and it is told as covered by that turn's own
// Stopped notice. Messages typed in Orca own no connector rows, so their cards stay paused.
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import { rejectedCardTransition } from '../queued-messages/journal-queue-fold'
import type { JournalLatestStop } from '../context-epochs/journal-stop-turn-end'
import type { JournalStopEvent } from '../durable-rows/journal-row-schema'
import { personStopTookBack, stopMayHaveRejected } from './journal-connector-stop-rule'
import { withdrawJournalConnectorReplies } from './journal-connector-replies'
import { readJournalDomainSubmissionAttempt } from '../journal-domain-submission-records'
import {
  journalDomainQueueRow,
  replaceJournalDomainQueueRow,
  type JournalDomainQueueRow
} from '../journal-domain-queue-rows'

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

// Whether this message's rows were open when the saved person's Stop, whose cloud tells a message
// it takes back with its turn, marked them.
function coveredBy(
  db: Database.Database,
  target: Target,
  stop: JournalStopEvent | null | undefined,
  ids: readonly string[]
): boolean {
  const marked = db.prepare(`SELECT 1 FROM journal_connector_replies
    WHERE session_id=? AND epoch=? AND message_id=? AND outcome IS NULL AND stop_covers_at=? LIMIT 1`)
  return (
    stop?.reason === 'user-stop' &&
    ids.some((id) => marked.get(target.sessionId, target.epoch, id, stop.at) !== undefined)
  )
}

/** How a send this Stop took back is told: covered by the turn it stopped, whose own notice says
 *  Stopped; with no turn to cover it, or a cloud that can't say so, withdrawn with its own. */
const takenBackOutcome = (covered: boolean, stop: JournalStopEvent | null | undefined) =>
  covered && stop?.turnId !== undefined ? 'stop_covered' : 'withdrawn'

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
    coveredBy(db, target, stop, [settled.messageId]) &&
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
  const stop = savedStop(db, target)?.event ?? null
  if (
    ownsOpenReplies(db, target, ids) &&
    !cardStillRuns(db, target, send) &&
    personStopTookBack(send, stop)
  ) {
    const outcome = takenBackOutcome(coveredBy(db, target, stop, ids), stop)
    withdrawJournalConnectorReplies(db, target, ids, savedAt, outcome)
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
 *  it. A person's Stop (not a close, whose held cards run later) whose cloud takes it takes every
 *  connector card still waiting out of the queue, the cards of those sends included. Returns the cards it took. */
export function withdrawStopTakenBackReplies(
  db: Database.Database,
  target: Target,
  messageIds: readonly string[],
  savedAt: number,
  { covers }: { covers: boolean }
): QueuedMessageRow[] {
  const cards: QueuedMessageRow[] = []
  const stop = savedStop(db, target)?.event
  if (covers && stop?.reason === 'user-stop') {
    db.prepare(`UPDATE journal_connector_replies SET stop_covers_at=?
      WHERE session_id=? AND epoch=? AND outcome IS NULL`).run(
      stop.at,
      target.sessionId,
      target.epoch
    )
    for (const queued of waitingConnectorCards(db, target)) {
      const card = withdrawnCard(queued.card)
      replaceJournalDomainQueueRow(db, target, queued, card)
      withdrawJournalConnectorReplies(
        db,
        target,
        [card.messageId],
        savedAt,
        takenBackOutcome(true, stop)
      )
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
