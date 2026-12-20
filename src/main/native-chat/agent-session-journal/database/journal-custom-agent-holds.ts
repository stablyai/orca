import type Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from './journal-database'

export const CUSTOM_AGENT_HOLD = 'requires_opencode_agent'

function hasCustomAgent(payload: 'payload_json' | 'OLD.payload_json' | 'NEW.payload_json'): string {
  return `instr(${payload}, 'opencode:') > 0 AND json_valid(${payload})
    AND (json_extract(${payload}, '$.options.interactionMode') GLOB 'opencode:?*'
      OR json_extract(${payload}, '$.targetSelection.options.interactionMode') GLOB 'opencode:?*')`
}

function needsHold(row: '' | 'NEW.'): string {
  return `${row}state IN ('waiting','returned')
    AND ${hasCustomAgent(`${row}payload_json`)}
    AND json_extract(${row}payload_json, '$.holdReason') IS NULL`
}

const restoreHold = `UPDATE journal_queue_cards
  SET payload_json=json_set(payload_json, '$.holdReason', '${CUSTOM_AGENT_HOLD}')`

// Recovery inserts and returns must both be held before a legacy batch can replace the card.
function restoreTrigger(name: string, event: 'INSERT' | 'UPDATE OF state, payload_json'): string {
  return `CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${event} ON journal_queue_cards
    WHEN ${needsHold('NEW.')}
    BEGIN
      ${restoreHold}
      WHERE session_id=NEW.session_id AND epoch=NEW.epoch AND message_id=NEW.message_id;
    END;`
}

export function ensureCustomAgentHolds(db: Database.Database): void {
  const installed = db
    .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='trigger'
    AND name IN ('journal_guard_agent_send_v2','journal_hold_agent_insert','journal_hold_agent_update')`)
    .get()
  if (installed?.n === 3) {
    return
  }
  runJournalTransaction(db, () => {
    // A legacy Send clears the hold in the same transaction as admission, even for delayed sends.
    db.exec(`DROP TRIGGER IF EXISTS journal_keep_custom_agent_hold;
      DROP TRIGGER IF EXISTS journal_guard_custom_agent_send;
      DROP TRIGGER IF EXISTS journal_hold_returned_agent;
      CREATE TRIGGER IF NOT EXISTS journal_guard_agent_send_v2
      BEFORE UPDATE OF state, payload_json ON journal_queue_cards
      WHEN OLD.state IN ('waiting', 'returned') AND NEW.state IN ('waiting', 'dispatched')
        AND ${hasCustomAgent('OLD.payload_json')}
        AND json_extract(NEW.payload_json, '$.holdReason') IS NULL
      BEGIN
        SELECT RAISE(ABORT, 'Queued agent selection requires a compatible Orca version');
      END;
      ${restoreTrigger('journal_hold_agent_insert', 'INSERT')}
      ${restoreTrigger('journal_hold_agent_update', 'UPDATE OF state, payload_json')}
      ${restoreHold} WHERE ${needsHold('')}`)
  })
}
