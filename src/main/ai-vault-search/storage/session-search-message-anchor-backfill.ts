import type { TranscriptMessage } from '../../ai-vault/transcripts/session-transcript-consumers'
import type SyncDatabase from '../../sqlite/sync-database'
import { insertSearchMessage } from './session-search-message-rows'

/** Confirm the old rows still describe the same messages before giving them new addresses. */
export function backfillSessionSearchMessageAnchors(
  db: SyncDatabase,
  sessionRowId: number,
  source: () => Iterable<TranscriptMessage>
): number | null {
  const entries = db
    .prepare(`SELECT m.role, m.ts, m.text_truncated,
    CASE m.role WHEN 'user' THEN f.user_text WHEN 'tool' THEN f.tool_text ELSE f.assistant_text END AS text
    FROM messages m CROSS JOIN messages_fts f ON f.rowid=m.id
    WHERE m.session_row_id=? ORDER BY m.id`)
    .iterate(sessionRowId)
  try {
    for (const message of source()) {
      const row = entries.next().value
      if (!row) {
        break
      }
      if (
        row.role !== message.role ||
        row.ts !== message.timestamp ||
        row.text !== message.text ||
        row.text_truncated !== (message.textTruncated ? 1 : 0)
      ) {
        return null
      }
    }
    if (!entries.next().done) {
      return null
    }
  } finally {
    entries.return?.(undefined)
  }
  const ids = db
    .prepare('SELECT id, message_anchor FROM messages WHERE session_row_id=? ORDER BY id')
    .iterate(sessionRowId)
  const update = db.prepare('UPDATE messages SET message_anchor=? WHERE id=?')
  let added = 0
  let end = false
  try {
    for (const message of source()) {
      const row = end ? undefined : ids.next().value
      if (row) {
        const anchor = message.messageAnchor ?? null
        if (row.message_anchor !== anchor) {
          update.run(anchor, row.id)
        }
      } else {
        end = true
        insertSearchMessage(db, sessionRowId, message)
        added++
      }
    }
  } finally {
    ids.return?.(undefined)
  }
  return added
}
