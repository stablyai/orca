import type Database from '../../../sqlite/sync-database'
import {
  journalDomainAdmittedPersonal,
  readJournalDomainQueueRow,
  replaceJournalDomainQueueRow,
  SELECT_JOURNAL_DOMAIN_QUEUE_ROW
} from '../journal-domain-queue-rows'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'

type Target = { sessionId: string; epoch: string }

/** A person's steer waits for the turn Stop ended; it must not join the next send's turn, so it
 *  waits as an ordinary card, as a send Stop withdrew does. */
export function stoppedPersonalSteerCard(card: QueuedMessageRow): QueuedMessageRow {
  return card.deliveryMode === 'steer' && journalDomainAdmittedPersonal(card) && !card.body.command
    ? { ...card, deliveryMode: 'queue' }
    : card
}

export function queueWaitingPersonalSteers(
  db: Database.Database,
  target: Target
): QueuedMessageRow[] {
  return db
    .prepare(`${SELECT_JOURNAL_DOMAIN_QUEUE_ROW} INDEXED BY journal_queue_order
      WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND state='waiting'
      AND json_extract(payload_json,'$.deliveryMode')='steer'`)
    .all(target.sessionId, target.epoch)
    .flatMap((row) => {
      const prior = readJournalDomainQueueRow(target.sessionId, row)
      const card = stoppedPersonalSteerCard(prior.card)
      if (card === prior.card) {
        return []
      }
      replaceJournalDomainQueueRow(db, target, prior, card)
      return [card]
    })
}
