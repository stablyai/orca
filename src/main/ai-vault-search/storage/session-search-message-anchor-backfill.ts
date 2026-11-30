import type { TranscriptMessage } from '../../ai-vault/transcripts/session-transcript-consumers'
import type SyncDatabase from '../../sqlite/sync-database'
import { insertSearchMessage } from './session-search-message-rows'

/** Confirm the old rows still describe the same messages before giving them new addresses. */
export function backfillSessionSearchMessageAnchors(
  db: SyncDatabase,
  sessionRowId: number,
  source: Iterable<TranscriptMessage>
): number | null {
  const entries = db
    .prepare(`SELECT m.id, m.role, m.ts, m.text_truncated, m.message_anchor,
    CASE m.role WHEN 'user' THEN f.user_text WHEN 'tool' THEN f.tool_text ELSE f.assistant_text END AS text
    FROM messages m CROSS JOIN messages_fts f ON f.rowid=m.id
    WHERE m.session_row_id=? ORDER BY m.id`)
    .iterate(sessionRowId)
  const update = db.prepare('UPDATE messages SET message_anchor=? WHERE id=?')
  db.exec('SAVEPOINT fill_message_anchors')
  let matched = false
  let added = 0
  let atEnd = false
  try {
    for (const message of source) {
      const row = atEnd ? undefined : entries.next().value
      if (!row) {
        atEnd = true
        insertSearchMessage(db, sessionRowId, message)
        added++
        continue
      }
      if (
        row.role !== message.role ||
        row.ts !== message.timestamp ||
        row.text !== message.text ||
        row.text_truncated !== (message.textTruncated ? 1 : 0)
      ) {
        return null
      }
      const anchor = message.messageAnchor ?? null
      if (row.message_anchor !== anchor) {
        update.run(anchor, row.id)
      }
    }
    matched = atEnd || entries.next().done === true
    return matched ? added : null
  } finally {
    entries.return?.(undefined)
    if (!matched) {
      db.exec('ROLLBACK TO fill_message_anchors')
    }
    db.exec('RELEASE fill_message_anchors')
  }
}
