import type Database from '../../../sqlite/sync-database'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'

// Older hosts strip unknown options but honor unknown holds. Only a reader that understands
// the stored program can lift this compatibility hold, never a user's or delivery hold.
export const BLUE_HOLD = 'requires_daybreak_blue'

export function requiresBlue(card: QueuedMessageRow): boolean {
  return (
    card.options?.cyberAccessProgram === 'daybreakBlue' ||
    card.targetSelection?.options?.cyberAccessProgram === 'daybreakBlue'
  )
}

export function storedHold(card: QueuedMessageRow, reason: string | null): string | null {
  return reason ?? (card.state === 'waiting' && requiresBlue(card) ? BLUE_HOLD : null)
}

/** A hold alone cannot stop an explicit Send on a downgraded host. Leave the actual state
 * readable for cleanup and recovery. Only a program-aware writer advances the marker when
 * claiming the card. SQLite aborts an old claim in its admission transaction, before handoff.
 */
export function ensureDaybreakQueueGuard(db: Database.Database): void {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS journal_guard_daybreak_claim
    AFTER UPDATE OF state,payload_json ON journal_queue_cards
    WHEN OLD.daybreak_revision IS NOT NULL AND NEW.daybreak_revision IS OLD.daybreak_revision
      AND NEW.state != 'withdrawn'
    BEGIN
      SELECT RAISE(ABORT,'This queued message requires a Daybreak-capable host')
      WHERE NEW.state='dispatched' OR (
        json_extract(NEW.payload_json,'$.options.cyberAccessProgram') IS NOT 'daybreakBlue'
        AND json_extract(NEW.payload_json,'$.targetSelection.options.cyberAccessProgram') IS NOT 'daybreakBlue'
      );
      -- An older recovery or edit can put the card back in the queue without a hold.
      UPDATE journal_queue_cards
        SET payload_json=json_set(NEW.payload_json,'$.holdReason','${BLUE_HOLD}')
        WHERE rowid=NEW.rowid AND NEW.state='waiting'
          AND json_extract(NEW.payload_json,'$.holdReason') IS NULL;
    END;
  `)
}
