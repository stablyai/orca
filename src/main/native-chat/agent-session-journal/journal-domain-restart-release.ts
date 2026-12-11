import type Database from '../../sqlite/sync-database'
import { journalDomainHeldMessageIds } from './journal-domain-edit-leases'
import {
  readJournalDomainQueuePauseContext,
  writeJournalDomainQueueReopenMark
} from './journal-domain-queue-pauses'
import {
  downgradeJournalDomainRestartSteers,
  readJournalDomainQueueRow,
  SELECT_JOURNAL_DOMAIN_QUEUE_ROW
} from './journal-domain-queue-rows'
import {
  writeJournalDomainControlMark,
  type JournalDomainControlCommit,
  type JournalRestartRelease,
  type JournalRestartReleaseRefusal
} from './journal-domain-control-mark'
import type { JournalWriterOperation } from './journal-writer-command'
import {
  queuePauseHoldingInContext,
  type QueuePauseContext
} from './queued-messages/queued-message-pause'
import {
  journalQueueHeldBoundary,
  journalQueueRestartBoundary,
  journalReopenFloorRestart,
  type JournalReopenFloor
} from './queued-messages/queued-message-pause-marks'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

type Target = { sessionId: string; epoch: string }
type Release = Extract<JournalWriterOperation, { kind: 'queue-restart-release' }>
type ReleaseOptions = Pick<Release, 'automatic' | 'onlyUnattended'>

export const JOURNAL_RESTART_RELEASE_LOOP_SQL = `SELECT EXISTS(SELECT 1
  FROM journal_submission_attempts INDEXED BY journal_submission_submitted
  WHERE session_id=? AND epoch=? AND current=1 AND submitted_sequence IS NOT NULL
    AND submitted_sequence>? AND admitted_personal=1) AS loops`

// The partial index's own state term lets SQLite prove the index covers these rows.
export const JOURNAL_RESTART_RELEASE_CANDIDATES_SQL = `SELECT DISTINCT head.session_id, head.epoch,
    head.last_sequence
  FROM journal_queue_cards card INDEXED BY journal_queue_order
  JOIN journal_chat_state head ON head.session_id=card.session_id AND head.epoch=card.epoch
  WHERE card.state IN ('waiting','returned') AND card.state='waiting'
    AND COALESCE(json_extract(card.payload_json,'$.unattended'),0)=0
    AND json_extract(card.payload_json,'$.body.from') IS NULL
    AND json_extract(card.payload_json,'$.holdReason') IS NULL`

/**
 * Why a restart's hold must stay, or null when it may be released. Only the writer's answer, inside
 * the release, decides; the launch sweep asks first only to avoid opening chats it would refuse.
 */
export function journalDomainRestartReleaseRefusal(
  db: Database.Database,
  target: Target,
  context: QueuePauseContext,
  now: number,
  options: ReleaseOptions
): JournalRestartReleaseRefusal | null {
  // A Stop, failure or Clear waits for the person whatever the restart did.
  if (context.pauses.some((pause) => pause.reason !== 'restarted')) {
    return 'paused'
  }
  if (journalDomainHeldMessageIds(db, target, now).length > 0) {
    return 'editing'
  }
  const { epoch, marks, reopenFloor } = context
  const held = journalQueueHeldBoundary(epoch, marks, reopenFloor)
  const restart = journalQueueRestartBoundary(epoch, marks, reopenFloor)
  const holds = (sequence: number, card: QueuedMessageRow) =>
    sequence > 0 &&
    queuePauseHoldingInContext(
      { ...context, pauses: [{ reason: 'restarted', since: { epoch, sequence } }] },
      card
    ) !== undefined
  let after: [number, string] | undefined
  let blocked = false
  for (;;) {
    const rows = db
      .prepare(`${SELECT_JOURNAL_DOMAIN_QUEUE_ROW} WHERE session_id=? AND epoch=?
        AND state IN ('waiting','returned') ${after ? 'AND (position,message_id)>(?,?)' : ''}
        ORDER BY position,message_id LIMIT 64`)
      .all(target.sessionId, target.epoch, ...(after ?? []))
    if (rows.length === 0) {
      break
    }
    for (const row of rows) {
      const { card } = readJournalDomainQueueRow(target.sessionId, row, false)
      after = [card.position, card.messageId]
      const personal = card.unattended !== true
      // Releasing a later card would let its acceptance lift a card the person must release.
      if (personal && holds(held, card)) {
        return 'held'
      }
      if (card.state === 'returned' || card.holdReason !== null) {
        blocked = true
      } else if (personal && holds(restart, card)) {
        if (blocked) {
          return 'order'
        }
        if (options.onlyUnattended) {
          return 'personal'
        }
      }
    }
  }
  return options.automatic && restartReleaseLoops(db, target, context) ? 'loop' : null
}

/** After an automatic release, a personal card was sent and never accepted: it may have crashed
 *  the agent, so the next launch leaves the queue to the person. Mail turns do not count. */
function restartReleaseLoops(
  db: Database.Database,
  target: Target,
  context: QueuePauseContext
): boolean {
  const released = context.marks.restartReleasedSequence ?? 0
  if (released === 0 || (context.latestPersonAcceptedTurnSequence ?? 0) > released) {
    return false
  }
  const row = db
    .prepare(JOURNAL_RESTART_RELEASE_LOOP_SQL)
    .get(target.sessionId, target.epoch, released)
  return Number(row?.loops) === 1
}

/**
 * Chats a launch may open to release what a restart held: a waiting card of the person's, and no
 * refusal from the writer's own guard once open recovery marks the restart just past the head.
 */
export function readJournalDomainRestartReleaseCandidates(
  db: Database.Database,
  now: number
): string[] {
  const chats = db.prepare(JOURNAL_RESTART_RELEASE_CANDIDATES_SQL).all()
  return chats.flatMap((chat) => {
    const target = { sessionId: String(chat.session_id), epoch: String(chat.epoch) }
    const floor = { epoch: target.epoch, sequence: Number(chat.last_sequence) + 1 }
    const context = readJournalDomainQueuePauseContext(db, target, floor, [])
    const options = { automatic: true } as const
    return journalDomainRestartReleaseRefusal(db, target, context, now, options) === null
      ? [target.sessionId]
      : []
  })
}

/**
 * Lifts the restart part of the hold in one transaction: a restart floor whose mark rolled back is
 * written first, then every earlier steer becomes an ordinary message, then the guard decides. A
 * failed step rolls all of it back. A close or split floor is never written as a restart mark.
 */
export function releaseJournalDomainRestartHold(
  db: Database.Database,
  target: Target,
  operation: Release,
  facts: { reopenFloor?: JournalReopenFloor | null },
  savedAt: number,
  result: JournalDomainControlCommit
): JournalDomainControlCommit {
  const floor = facts.reopenFloor ?? null
  const { marks } = readJournalDomainQueuePauseContext(db, target, floor, [])
  const write = (change: (sequence: number) => readonly string[] | void) =>
    writeJournalDomainControlMark(db, target, operation.fence, savedAt, result, change)
  // A floor from another epoch has no card here and is not written.
  const standing = floor?.epoch === target.epoch ? journalReopenFloorRestart(floor) : 0
  if (standing > marks.reopenedSequence) {
    write((sequence) =>
      writeJournalDomainQueueReopenMark(db, target, sequence, standing, 'restart')
    )
  }
  const boundary = journalQueueRestartBoundary(target.epoch, marks, floor)
  const steers = boundary > 0 ? downgradeJournalDomainRestartSteers(db, target, boundary) : []
  let answer: JournalRestartRelease = { released: false }
  if (boundary > (marks.restartReleasedSequence ?? 0)) {
    const context = readJournalDomainQueuePauseContext(db, target, floor, [])
    const refusal = journalDomainRestartReleaseRefusal(db, target, context, savedAt, operation)
    answer = refusal === null ? { released: true } : { released: false, refusal }
  }
  result.value = answer
  const { released } = answer
  if (released || steers.length > 0) {
    write((sequence) => {
      if (released) {
        db.prepare(`UPDATE journal_chat_state SET queue_restart_released_sequence=?
          WHERE session_id=? AND epoch=?`).run(sequence, target.sessionId, target.epoch)
      }
      return steers
    })
  }
  return result
}
