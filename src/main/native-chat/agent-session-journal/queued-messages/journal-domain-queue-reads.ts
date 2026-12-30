import type Database from '../../../sqlite/sync-database'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { JournalLatestStop } from '../context-epochs/journal-stop-turn-end'
import { compareQueuedRows } from '../input-order/journal-queued-row-index'
import {
  deriveQueuePauses,
  failedQueueTurnSequence,
  type DerivedQueuePause
} from './queued-message-pause'
import {
  journalQueueLostConversationBoundary,
  journalUserStopInForce,
  type JournalReopenFloor
} from './queued-message-pause-marks'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'
import {
  earliestUsageLimitItem,
  smallUsageLimitItem
} from '../status/journal-sql-usage-limit-lookup'
import { readJournalDomainQueueFailure } from './journal-domain-queue-failures'
import type { QueuedMessageRow } from './queued-message-table'
import {
  readJournalDomainQueueRow,
  SELECT_JOURNAL_DOMAIN_QUEUE_ROW
} from '../journal-domain-queue-rows'
import {
  readJournalDomainQueuePauseContext,
  readJournalDomainQueueStopState,
  readJournalQueuePauseHead
} from './journal-domain-queue-pauses'

type Target = { sessionId: string; epoch: string }

function failedAtUsageLimit(scope: JournalSqlScope, id: string): boolean | null {
  if (hasJournalLookupIndex(scope.db, 'journal_items_usage_limit_status')) {
    return earliestUsageLimitItem(scope, id, '', []) !== null
  }
  // During index creation, never fall back to scanning the entire turn on the writer lane.
  const probe = smallUsageLimitItem(scope, id, '', [])
  return probe ? typeof probe.item_id === 'string' : null
}

export function readQueueResumeCauses(scope: JournalSqlScope, floor: JournalReopenFloor | null) {
  const { db, epoch } = scope
  const { head, marks } = readJournalQueuePauseHead(db, scope)
  const failure = readJournalDomainQueueFailure(db, scope)
  const failedAt = failedQueueTurnSequence(failure.failedAt, marks.resumedSequence)
  const accepted = Number(head.latest_person_accepted ?? 0)
  const lifted = Math.max(accepted, marks.resumedSequence)
  const active = (sequence: number) => (sequence > lifted ? sequence : 0)
  const current = floor?.epoch === epoch ? floor : null
  const restart = Math.max(marks.reopenedSequence, current?.sequence ?? 0)
  const held = Math.min(marks.heldSequence ?? 0, marks.reopenedSequence)
  const lost = head.queue_lost_held_json ? JSON.parse(String(head.queue_lost_held_json)) : null
  const clear = marks.cleared
  return {
    epoch,
    stop: journalUserStopInForce(marks, accepted)?.sequence ?? 0,
    failure:
      failedAt && failure.turnItemId !== null
        ? {
            turnItemId: failure.turnItemId,
            failedAt,
            failedAtUsageLimit: failedAtUsageLimit(scope, failure.turnItemId)
          }
        : null,
    clear: clear && !clear.lifted && active(clear.sequence) ? clear.operationId : null,
    clearAt: clear && !clear.lifted ? active(clear.sequence) : 0,
    restart: restart > (marks.restartReleasedSequence ?? 0) ? active(restart) : 0,
    held: active(Math.max(held, current?.held ?? 0)),
    mail: active(Math.min(Number(head.queue_mail_held_sequence ?? 0), held)),
    lost: active(journalQueueLostConversationBoundary(epoch, lost, current))
  }
}

export type QueueResumeCauses = ReturnType<typeof readQueueResumeCauses>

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

export function readJournalDomainUserStopInForce(
  db: Database.Database,
  target: Target
): JournalLatestStop | null {
  const stop = readJournalDomainQueueStopState(db, target)
  return journalUserStopInForce(stop.marks, stop.latestPersonAcceptedTurnSequence)
}
