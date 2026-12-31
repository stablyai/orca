import type Database from '../../../sqlite/sync-database'

const forget = (row: 'NEW' | 'OLD', position: string) =>
  `BEGIN DELETE FROM journal_outline_cache WHERE session_id=${row}.session_id
    AND epoch=${row}.epoch AND source_sequence>=${position}; END;`

/** The row's own place, or an earlier place of its turn or of the message that opened its turn. */
const EARLIEST_PLACE = `MIN(NEW.sequence,IFNULL((SELECT MIN(sequence) FROM journal_items
    WHERE session_id=NEW.session_id AND epoch=NEW.epoch
    AND item_id IN (NEW.turn_item_id,NEW.opener_item_id)),NEW.sequence))`
const SEND_PLACE = `(SELECT sequence FROM journal_items
    WHERE session_id=NEW.session_id AND epoch=NEW.epoch AND item_id=NEW.item_id)`

// No user_version change: these also run inside an older build's writes, so a change to a saved
// question always forgets the saved outline. A migration that rebuilds either table drops them
// with it; this runs after every migration and puts them back before the first write.
const JOURNAL_OUTLINE_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS journal_outline_item_added AFTER INSERT ON journal_items
  WHEN NEW.outline_source_json IS NOT NULL ${forget('NEW', EARLIEST_PLACE)}
CREATE TRIGGER IF NOT EXISTS journal_outline_item_changed
  AFTER UPDATE OF sequence,sequence_index,hidden,outline_source_json ON journal_items
  WHEN OLD.outline_source_json IS NOT NULL OR NEW.outline_source_json IS NOT NULL
  ${forget('NEW', `MIN(OLD.sequence,${EARLIEST_PLACE})`)}
CREATE TRIGGER IF NOT EXISTS journal_outline_item_removed AFTER DELETE ON journal_items
  WHEN OLD.outline_source_json IS NOT NULL ${forget('OLD', 'OLD.sequence')}
CREATE TRIGGER IF NOT EXISTS journal_outline_send_added AFTER INSERT ON journal_submission_attempts
  ${forget('NEW', SEND_PLACE)}
CREATE TRIGGER IF NOT EXISTS journal_outline_send_changed
  AFTER UPDATE OF current,outline_json ON journal_submission_attempts
  ${forget('NEW', SEND_PLACE)}`

export function ensureJournalOutlineTriggers(db: Database.Database): void {
  db.exec(JOURNAL_OUTLINE_TRIGGERS)
}
