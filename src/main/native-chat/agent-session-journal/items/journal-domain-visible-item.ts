import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readJournalStoredItem } from './journal-stored-output-rows'

/** A visible item by its key or a provider alias of it. */
export function readJournalDomainVisibleItem(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  key: string
): AgentJournalRenderItem | null {
  const row = db
    .prepare(`SELECT payload_json FROM journal_items
    WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=COALESCE((SELECT item_id FROM journal_item_aliases
      WHERE session_id=? AND epoch=? AND provider_item_id=?),?)`)
    .get(target.sessionId, target.epoch, target.sessionId, target.epoch, key, key)
  return row ? readJournalStoredItem(db, [target.sessionId, target.epoch], row.payload_json) : null
}
