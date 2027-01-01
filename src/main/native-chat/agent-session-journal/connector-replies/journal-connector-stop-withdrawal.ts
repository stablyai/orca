// A send a person's Stop or close took back reads as stopped in its conversation, never as failed.
// Decided in the transaction that saves the rejection: the chat keeps only its latest Stop, so a
// later Stop would hide the one that took the send back. Where the connector's cloud takes it (the
// Stop marked the open rows, stop_covers_at), a connector's message still waiting behind the stopped
// turn is stopped with it: its card leaves the queue, and it is told as covered by that turn's own
// Stopped notice. Messages typed in Orca own no connector rows, so their cards stay paused.
import type Database from '../../../sqlite/sync-database'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  queuedByPersonInOrca,
  type QueuedMessageRow
} from '../queued-messages/queued-message-table'
import { rejectedCardTransition } from '../queued-messages/journal-queue-fold'
import type { JournalLatestStop } from '../context-epochs/journal-stop-turn-end'
import type { JournalStopEvent } from '../durable-rows/journal-row-schema'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readJournalDomainVisibleItem } from '../items/journal-domain-visible-item'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import { personStopTookBack, stopMayHaveRejected } from './journal-connector-stop-rule'
import { withdrawJournalConnectorReplies } from './journal-connector-replies'
import { readJournalDomainSubmissionAttempt } from '../submissions/journal-domain-submission-records'
import { stoppedPersonalSteerCard } from '../stops/journal-domain-stop-steers'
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
  stop: JournalStopEvent | null,
  ids: readonly string[]
): boolean {
  const marked = db.prepare(`SELECT 1 FROM journal_connector_replies
    WHERE session_id=? AND epoch=? AND message_id=? AND outcome IS NULL AND stop_covers_at=? LIMIT 1`)
  return (
    stop?.reason === 'user-stop' &&
    ids.some((id) => marked.get(target.sessionId, target.epoch, id, stop.at) !== undefined)
  )
}

// Read at most once per writer transaction: finding the marker reads every item of a long turn.
function stoppedConversationsOnce(
  db: Database.Database,
  target: Target,
  stop: JournalStopEvent | null
): () => ReadonlySet<string> {
  let conversations: ReadonlySet<string> | undefined
  return () =>
    (conversations ??=
      stop?.turnId === undefined ? new Set() : stoppedTurnConversations(db, target, stop.turnId))
}

// The conversations the Stop's turn answers, by its opener's delivery and any it continued.
function stoppedTurnConversations(
  db: Database.Database,
  target: Target,
  turnId: string
): ReadonlySet<string> {
  const row = db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_named_turn
    WHERE session_id=? AND epoch=? AND turn_id=? AND hidden=0 AND turn_marker=1
    ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`)
    .get(target.sessionId, target.epoch, turnId)
  const turn = row
    ? readAgentJournalTurn(
        readJournalStoredItem(db, [target.sessionId, target.epoch], row.payload_json).body
      )
    : null
  const opener = turn?.userItemId ? readJournalDomainVisibleItem(db, target, turn.userItemId) : null
  const body = opener?.body.kind === 'message' ? opener.body : null
  return new Set(
    [
      ...(body?.connectorClaim?.origin ?? []),
      ...(body?.connectorDelivery ? [body.connectorDelivery] : [])
    ].map((stamp) =>
      JSON.stringify([stamp.account, stamp.conversation.source, stamp.conversation.externalId])
    )
  )
}

/** How a send this Stop took back is told: covered by the turn it stopped when that turn's own
 *  Stopped notice lands in each of its conversations; otherwise (a turn typed in Orca, another
 *  thread's, or a cloud that can't say so) withdrawn with its own. */
function takenBackOutcome(
  db: Database.Database,
  target: Target,
  covered: boolean,
  stoppedConversations: () => ReadonlySet<string>,
  ids: readonly string[]
): 'stop_covered' | 'withdrawn' {
  if (!covered) {
    return 'withdrawn'
  }
  const answered = stoppedConversations()
  const rows = db.prepare(`SELECT account, source, external_id FROM journal_connector_replies
    WHERE session_id=? AND epoch=? AND message_id=? AND outcome IS NULL`)
  const conversations = ids.flatMap((id) => rows.all(target.sessionId, target.epoch, id))
  return conversations.length > 0 &&
    conversations.every((row) =>
      answered.has(JSON.stringify([row.account, row.source, row.external_id]))
    )
    ? 'stop_covered'
    : 'withdrawn'
}

const withdrawnCard = (card: QueuedMessageRow): QueuedMessageRow => ({
  ...card,
  state: 'withdrawn',
  holdReason: null
})

const returnedStoppedCard = (
  card: QueuedMessageRow,
  send: Pick<AgentJournalSubmission, 'reason' | 'rejection'>
): QueuedMessageRow => ({
  ...stoppedPersonalSteerCard(card),
  state: 'returned',
  holdReason: null,
  returnedReason: send.reason,
  returnedRejection: send.rejection ?? null,
  consumedAs: null
})

function userStopTookBack(send: AgentJournalSubmission, stop: JournalLatestStop | null): boolean {
  if (
    !stop ||
    stop.event.reason !== 'user-stop' ||
    send.keptAsQueuedMessageId !== undefined ||
    (send.submittedSequence !== undefined && stop.sequence <= send.submittedSequence)
  ) {
    return false
  }
  return (
    personStopTookBack(send, stop.event) ||
    (send.submittedSequence !== undefined &&
      readAgentSessionFailureFact(send.rejection)?.kind === 'cancelled')
  )
}

/** What a rejected send's card becomes (rejectedCardTransition), except when the saved person's
 *  Stop took its send back: a connector's card leaves the queue instead of waiting again
 *  (withdrawStopRejectedConnectorReplies then tells its rows). Only a Gajae Code send taken back
 *  by user Stop needs explicit Retry; other personal cards keep the ordinary queue behavior. */
export function stopRejectedCard(
  db: Database.Database,
  target: Target,
  card: QueuedMessageRow,
  send: AgentJournalSubmission,
  sentByGajaeCode: boolean,
  commandTurnReported: boolean
): QueuedMessageRow {
  const settled = rejectedCardTransition(card, send, commandTurnReported)
  if (settled.state !== 'waiting') {
    return settled
  }
  const stop = savedStop(db, target)
  const event = stop?.event ?? null
  const requiresRetry =
    sentByGajaeCode &&
    queuedByPersonInOrca(card) &&
    userStopTookBack(send, stop) &&
    !ownsOpenReplies(db, target, rowIdsOf(send))
  if (!personStopTookBack(send, event) && !requiresRetry) {
    return settled
  }
  if (coveredBy(db, target, event, [settled.messageId])) {
    return withdrawnCard(settled)
  }
  return requiresRetry ? returnedStoppedCard(settled, send) : stoppedPersonalSteerCard(settled)
}

/** Withdraws the rows of each send the saved person's Stop took back, once the rejection and any
 *  card it returned are saved. */
function withdrawTakenBack(
  db: Database.Database,
  target: Target,
  send: AgentJournalSubmission,
  savedAt: number,
  stop: JournalStopEvent | null,
  stoppedConversations: () => ReadonlySet<string>
): void {
  const ids = rowIdsOf(send)
  if (
    ownsOpenReplies(db, target, ids) &&
    !cardStillRuns(db, target, send) &&
    personStopTookBack(send, stop)
  ) {
    const outcome = takenBackOutcome(
      db,
      target,
      coveredBy(db, target, stop, ids),
      stoppedConversations,
      ids
    )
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
    const stop = savedStop(db, target)?.event ?? null
    withdrawTakenBack(db, target, send, savedAt, stop, stoppedConversationsOnce(db, target, stop))
  }
}

/** Finish the Stop's own withdrawals after saving its mark: connector coverage takes precedence,
 *  and personal Gajae Code sends taken back during startup need explicit Retry. */
export function settleStopTakenBackQueuedSends(
  db: Database.Database,
  target: Target,
  messageIds: readonly string[],
  savedAt: number,
  { covers }: { covers: boolean }
): QueuedMessageRow[] {
  const cards: QueuedMessageRow[] = []
  const stop = savedStop(db, target)?.event ?? null
  const stoppedConversations = stoppedConversationsOnce(db, target, stop)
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
      const ids = [card.messageId]
      const outcome = takenBackOutcome(db, target, true, stoppedConversations, ids)
      withdrawJournalConnectorReplies(db, target, ids, savedAt, outcome)
      cards.push(card)
    }
  }
  for (const messageId of messageIds) {
    const attempt = readJournalDomainSubmissionAttempt(db, target, messageId, false)
    if (!attempt || !stopMayHaveRejected(attempt.submission)) {
      continue
    }
    const send = attempt.submission
    withdrawTakenBack(db, target, send, savedAt, stop, stoppedConversations)
    // Before any agent began preparing a send, use the admitted one only for a same-agent Send now.
    // The rejection already restored the card, before the Stop that owns it had a mark.
    const admitted = attempt.admission.providerHandle
    const agent =
      attempt.preparedBy ??
      (admitted?.kind === 'opaque' &&
      (!send.targetSelection || send.targetSelection.agent === admitted.agent)
        ? admitted.agent
        : undefined)
    if (
      stop?.reason !== 'user-stop' ||
      send.queuedMessageId === undefined ||
      agent !== 'gajae-code'
    ) {
      continue
    }
    const row = journalDomainQueueRow(db, target, send.queuedMessageId)
    if (
      row?.card.state === 'waiting' &&
      queuedByPersonInOrca(row.card) &&
      !ownsOpenReplies(db, target, rowIdsOf(send))
    ) {
      const card = returnedStoppedCard(row.card, send)
      replaceJournalDomainQueueRow(db, target, row, card)
      cards.push(card)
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
