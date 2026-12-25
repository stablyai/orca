import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type Database from '../../sqlite/sync-database'
import { invalidateJournalDomainQueue } from './journal-domain-queue-revision'
import type {
  JournalQueueReopenCause,
  JournalReopenFloor
} from './queued-messages/queued-message-pause-marks'

type Target = { sessionId: string; epoch: string }

/** The command appends its own reopen event before the admission event. Every cause but a lost
 *  conversation raises the reopen boundary, which older builds read; a close, split or mail also
 *  raises the held one, which a restart release never lifts. */
export function writeJournalDomainQueueReopenMark(
  db: Database.Database,
  target: Target,
  sequence: number,
  since: number,
  cause: JournalQueueReopenCause
): void {
  if (!db.isTransaction) {
    throw new Error('journal queue reopen requires its writer transaction')
  }
  const start = since > 0 && since <= sequence ? since : sequence
  const changed =
    cause === 'lost-conversation'
      ? holdForLostConversation(db, target, start)
      : raiseReopenBoundaries(db, target, start, cause)
  if (Number(changed.changes) !== 1) {
    throw new Error('journal queue reopen targets a retired chat epoch')
  }
  invalidateJournalDomainQueue(db, target, sequence)
}

function raiseReopenBoundaries(
  db: Database.Database,
  target: Target,
  start: number,
  cause: JournalQueueReopenCause
) {
  const held = cause === 'restart' ? 0 : start
  return db
    .prepare(`UPDATE journal_chat_state
    SET queue_reopened_sequence=MAX(queue_reopened_sequence,?),
      queue_held_sequence=MAX(queue_held_sequence,?),
      queue_mail_held_sequence=MAX(queue_mail_held_sequence,?) WHERE session_id=? AND epoch=?`)
    .run(start, held, cause === 'mail' ? start : 0, target.sessionId, target.epoch)
}

/** Its own mark, since it holds fewer cards than the others and must not replace one in force. The
 *  epoch retires it when an older build, which cannot reset it, forks the chat. */
function holdForLostConversation(db: Database.Database, target: Target, sequence: number) {
  const held: AgentJournalCursor = { epoch: target.epoch, sequence }
  return db
    .prepare('UPDATE journal_chat_state SET queue_lost_held_json=? WHERE session_id=? AND epoch=?')
    .run(JSON.stringify(held), target.sessionId, target.epoch)
}

/** Each standing floor is written with its own cause: only the restart part is released later. */
export function writeJournalDomainReopenFloor(
  db: Database.Database,
  target: Target,
  sequence: number,
  floor: JournalReopenFloor
): void {
  if (floor.sequence) {
    writeJournalDomainQueueReopenMark(db, target, sequence, floor.sequence, 'restart')
  }
  if (floor.held) {
    writeJournalDomainQueueReopenMark(db, target, sequence, floor.held, 'close')
  }
  if (floor.lost) {
    writeJournalDomainQueueReopenMark(db, target, sequence, floor.lost, 'lost-conversation')
  }
}
