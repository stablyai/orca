import type Database from '../../sqlite/sync-database'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import type { JournalLatestStop } from './context-epochs/journal-stop-turn-end'
import { compareQueuedRows } from './input-order/journal-queued-row-index'
import {
  deriveQueuePauses,
  queuePauseHolding,
  type DerivedQueuePause
} from './queued-messages/queued-message-pause'
import {
  journalUserStopInForce,
  type JournalReopenFloor
} from './queued-messages/queued-message-pause-marks'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'
import {
  readJournalDomainQueueRow,
  SELECT_JOURNAL_DOMAIN_QUEUE_ROW
} from './journal-domain-queue-rows'
import {
  readJournalDomainQueuePauseContext,
  readJournalDomainQueueStopState
} from './journal-domain-queue-pauses'

type Target = { sessionId: string; epoch: string }

export function readJournalDomainLiveQueueRows(db: Database.Database, target: Target) {
  return db
    .prepare(`${SELECT_JOURNAL_DOMAIN_QUEUE_ROW} WHERE session_id=? AND epoch=?
      AND state IN ('waiting','returned') ORDER BY position, message_id`)
    .all(target.sessionId, target.epoch)
    .map((row) => readJournalDomainQueueRow(target.sessionId, row))
}

/** A card a failed send returned, with whether an editor holds it and when its send was taken. */
export type JournalReturnedCard = {
  card: QueuedMessageRow
  editHeld: boolean
  /** Absent on a card whose send attempt is gone. */
  submittedAt?: number
}

/** The returned cards in queue order, in one read on the queue's order index. */
export function readJournalDomainReturnedCards(
  db: Database.Database,
  target: Target,
  now: number
): JournalReturnedCard[] {
  return db
    .prepare(`SELECT card.message_id, card.revision, card.state, card.position, card.payload_json, card.item_owner_json,
      EXISTS(SELECT 1 FROM journal_edit_leases AS lease
        WHERE lease.session_id=card.session_id AND lease.epoch=card.epoch
          AND lease.message_id=card.message_id AND lease.card_revision=card.revision
          AND lease.expires_at>?) AS edit_held,
      (SELECT attempt.submitted_at FROM journal_submission_attempts AS attempt
        WHERE attempt.session_id=card.session_id AND attempt.epoch=card.epoch
          AND attempt.message_id=card.message_id AND attempt.current=1) AS submitted_at
    FROM journal_queue_cards AS card INDEXED BY journal_queue_order
    WHERE card.session_id=? AND card.epoch=? AND card.state IN ('waiting','returned')
      AND card.state='returned'
    ORDER BY card.position, card.message_id`)
    .all(now, target.sessionId, target.epoch)
    .map((row) => ({
      card: readJournalDomainQueueRow(target.sessionId, row).card,
      editHeld: Boolean(row.edit_held),
      ...(typeof row.submitted_at === 'number' ? { submittedAt: row.submitted_at } : {})
    }))
}

/** Dispatched cards whose current attempt is still owed delivery, from the finite recovery index. */
function owedDispatchedCards(
  db: Database.Database,
  target: Target,
  owed: (submission: AgentJournalSubmission) => boolean
): QueuedMessageRow[] {
  return db
    .prepare(`SELECT card.message_id, card.revision, card.state, card.position, card.payload_json, card.item_owner_json,
      attempt.message_id AS attempt_id, attempt.payload_json AS attempt_json
    FROM journal_submission_attempts AS attempt INDEXED BY journal_submission_recovery
    JOIN journal_queue_cards AS card ON card.session_id=attempt.session_id
      AND card.epoch=attempt.epoch AND card.message_id=attempt.admission_family_id
    WHERE attempt.session_id=? AND attempt.epoch=? AND attempt.current=1
      AND (attempt.dispatch_state='pending' OR (attempt.dispatch_state='unknown' AND attempt.recovered=0))
      AND card.state='dispatched'`)
    .all(target.sessionId, target.epoch)
    .flatMap((row) => {
      const { card } = readJournalDomainQueueRow(target.sessionId, row)
      const submission: AgentJournalSubmission = JSON.parse(String(row.attempt_json))
      return card.consumedAs === String(row.attempt_id) && owed(submission) ? [card] : []
    })
}

export type JournalQueueReadCard = QueuedMessageRow & { rowRevision?: number }

/** Membership outlives automatic eligibility until the card's handoff completes. */
export function readJournalDomainQueueList(
  db: Database.Database,
  target: Target
): JournalQueueReadCard[] {
  return [
    ...readJournalDomainLiveQueueRows(db, target).map(({ card, revision }) => ({
      ...card,
      rowRevision: revision
    })),
    ...owedDispatchedCards(db, target, isQueuedAgentJournalSubmission)
  ].sort(compareQueuedRows)
}

export function readJournalDomainQueueHead(
  db: Database.Database,
  target: Target
): { lastSequence: number; queueRevision: number; clearedThrough: number } {
  const head = db
    .prepare(`SELECT last_sequence, queue_revision, queue_clear_sequence, queue_clear_operation_id
    FROM journal_chat_state WHERE session_id=? AND epoch=?`)
    .get(target.sessionId, target.epoch)
  if (!head) {
    throw new Error('journal queue read targets a retired chat epoch')
  }
  return {
    lastSequence: Number(head.last_sequence),
    queueRevision: Number(head.queue_revision),
    clearedThrough:
      head.queue_clear_operation_id === null ? 0 : Number(head.queue_clear_sequence ?? 0)
  }
}

/** A recovered doubt outlived its writer: nothing brings that card back to waiting. */
export function journalDomainQueueAwaitsReopen(db: Database.Database, target: Target): boolean {
  const waiting = db
    .prepare(`SELECT 1 FROM journal_queue_cards INDEXED BY journal_queue_order
      WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND state='waiting' LIMIT 1`)
    .get(target.sessionId, target.epoch)
  return waiting !== undefined || owedDispatchedCards(db, target, () => true).length > 0
}

/** Clear and reopen membership are listed only for cards a pause can hold. */
export function readJournalDomainQueuePauses(
  db: Database.Database,
  target: Target,
  reopenFloor: JournalReopenFloor | null,
  rows = readJournalDomainLiveQueueRows(db, target),
  releasedMailTurn?: string
): DerivedQueuePause[] {
  const cards = rows
    .map(({ card }) => card)
    .filter((card) => card.state === 'waiting' && card.holdReason === null)
  const context = readJournalDomainQueuePauseContext(
    db,
    target,
    reopenFloor,
    cards.map((card) => card.messageId),
    releasedMailTurn
  )
  const { cleared } = context.marks
  return deriveQueuePauses({
    ...context,
    marks: {
      ...context.marks,
      ...(cleared ? { cleared: { ...cleared, messageIds: [...context.clearMembers] } } : {})
    },
    cards
  })
}

/** Set while a failed turn's pause holds a waiting card; pages stop at the first held one. */
export function journalQueueFailureHold(
  db: Database.Database,
  target: Target,
  facts: { reopenFloor?: JournalReopenFloor | null; releasedMailTurn?: string }
): { heldBy: 'failed_turn' } | undefined {
  const failed = readJournalDomainQueuePauseContext(
    db,
    target,
    facts.reopenFloor ?? null,
    [],
    facts.releasedMailTurn
  ).pauses.filter((pause) => pause.reason === 'failed')
  if (failed.length === 0) {
    return undefined
  }
  let after: { position: number; messageId: string } | undefined
  for (;;) {
    const rows = db
      .prepare(`${SELECT_JOURNAL_DOMAIN_QUEUE_ROW} INDEXED BY journal_queue_order
        WHERE session_id=? AND epoch=? AND state IN ('waiting','returned')
        ${after ? 'AND (position,message_id)>(?,?)' : ''}
        ORDER BY position, message_id LIMIT 64`)
      .all(target.sessionId, target.epoch, ...(after ? [after.position, after.messageId] : []))
    for (const row of rows) {
      const { card } = readJournalDomainQueueRow(target.sessionId, row, false)
      if (queuePauseHolding(failed, card)) {
        return { heldBy: 'failed_turn' }
      }
      after = { position: card.position, messageId: card.messageId }
    }
    if (rows.length < 64) {
      return undefined
    }
  }
}

export function readJournalDomainUserStopInForce(
  db: Database.Database,
  target: Target
): JournalLatestStop | null {
  const stop = readJournalDomainQueueStopState(db, target)
  return journalUserStopInForce(stop.marks, stop.latestPersonAcceptedTurnSequence)
}
