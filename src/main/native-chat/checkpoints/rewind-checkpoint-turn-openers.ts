import type Database from '../../sqlite/sync-database'
import type { RewindCheckpointNextOpener } from './rewind-checkpoint-schema'

/** The turn-opening prompt after `itemId` in the journal's order; only such prompts take a baseline. */
export function readNextTurnOpener(
  db: Database.Database,
  sessionId: string,
  itemId: string
): RewindCheckpointNextOpener {
  const anchor = db
    .prepare(
      `SELECT s.sequence, COALESCE(s.sequence_index,0) AS sequence_index, s.ordinal
       FROM journal_items s JOIN journal_chat_state c ON c.session_id=s.session_id
       WHERE s.session_id=? AND s.epoch=c.epoch AND s.item_id=?`
    )
    .get(sessionId, itemId)
  if (!anchor) {
    return { kind: 'unplaced' }
  }
  const next = db
    .prepare(
      `SELECT i.item_id FROM journal_items i INDEXED BY journal_items_status_prompt
       JOIN journal_chat_state c ON c.session_id=i.session_id
       WHERE i.session_id=? AND i.epoch=c.epoch AND i.hidden=0 AND i.prompt=1
         AND (CASE WHEN json_valid(i.payload_json) THEN json_extract(i.payload_json,'$.turnScope.kind') END)='thread'
         AND (i.sequence, COALESCE(i.sequence_index,0), i.ordinal) > (?, ?, ?)
       ORDER BY i.sequence, i.sequence_index, i.ordinal LIMIT 1`
    )
    .get(sessionId, anchor.sequence, anchor.sequence_index, anchor.ordinal)
  return next ? { kind: 'next', itemId: String(next.item_id) } : { kind: 'latest' }
}
