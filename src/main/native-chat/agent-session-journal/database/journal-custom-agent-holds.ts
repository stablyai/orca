import type Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from './journal-database'

export const CUSTOM_AGENT_HOLD = 'requires_opencode_agent'

function hasCustomAgent(payload: string): string {
  return `instr(${payload}, 'opencode:') > 0 AND json_valid(${payload})
    AND (json_extract(${payload}, '$.options.interactionMode') GLOB 'opencode:?*'
      OR json_extract(${payload}, '$.targetSelection.options.interactionMode') GLOB 'opencode:?*')`
}

export function ensureCustomAgentHolds(db: Database.Database): void {
  // Older Send and delayed Send clear the hold inside the admission transaction.
  db.exec(`CREATE TRIGGER IF NOT EXISTS journal_guard_custom_agent_send
    BEFORE UPDATE OF payload_json ON journal_queue_cards
    WHEN OLD.state IN ('waiting', 'returned') AND NEW.state IN ('waiting', 'dispatched')
      AND ${hasCustomAgent('OLD.payload_json')}
      AND json_extract(NEW.payload_json, '$.holdReason') IS NULL
    BEGIN
      SELECT RAISE(ABORT, 'Queued agent selection requires a compatible Orca version');
    END;
    DROP TRIGGER IF EXISTS journal_keep_custom_agent_hold`)

  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='journal_hold_returned_agent'"
      )
      .get()
  ) {
    return
  }
  // A legacy Return clears the hold. Restore it before Send all can replace the card in a split.
  runJournalTransaction(db, () => {
    db.exec(`CREATE TRIGGER IF NOT EXISTS journal_hold_returned_agent
      AFTER UPDATE OF payload_json ON journal_queue_cards
      WHEN NEW.state = 'returned' AND ${hasCustomAgent('NEW.payload_json')}
        AND json_extract(NEW.payload_json, '$.holdReason') IS NULL
      BEGIN
        UPDATE journal_queue_cards
        SET payload_json=json_set(payload_json, '$.holdReason', '${CUSTOM_AGENT_HOLD}')
        WHERE session_id=NEW.session_id AND epoch=NEW.epoch AND message_id=NEW.message_id;
      END;
      UPDATE journal_queue_cards
      SET payload_json=json_set(payload_json, '$.holdReason', '${CUSTOM_AGENT_HOLD}')
      WHERE state IN ('waiting','returned') AND ${hasCustomAgent('payload_json')}
        AND json_extract(payload_json, '$.holdReason') IS NULL`)
  })
}
