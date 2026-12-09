import { createHash } from 'node:crypto'
import type Database from '../../sqlite/sync-database'

/** Inside the reader's WAL snapshot. Never ship JSON, provider handles or journal keys to a plugin. */
export function readJournalConversationActivity(db: Database.Database, sessionId: string) {
  const head = db
    .prepare(
      'SELECT epoch, context_boundary FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL'
    )
    .get(sessionId)
  const unknown = { sessionId, lastMessageAt: null, latestReplyRevision: null }
  if (!head) {
    return unknown
  }
  // A chat with a long trailing run of tool output is unknown rather than an unbounded scan.
  const candidates = db
    .prepare(`SELECT item_id, revision, message_role, kind, assistant_prose, context_clear FROM journal_items
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
    ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 256`)
    .all(sessionId, head.epoch)
  const clear = candidates.findIndex((row) => row.context_clear === 1)
  const messages = (clear === -1 ? candidates : candidates.slice(0, clear)).filter(
    (row) =>
      row.kind === 'message' &&
      (row.message_role === 'user' ||
        (row.message_role === 'assistant' && row.assistant_prose === 1))
  )
  const last = messages[0]
  if (!last) {
    return unknown
  }
  const observed = db
    .prepare(
      `SELECT json_extract(payload_json, '$.observedAt') at FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`
    )
    .get(sessionId, head.epoch, last.item_id)?.at
  const reply = messages.find((row) => row.message_role === 'assistant')
  const tail = reply
    ? db
        .prepare(
          'SELECT MAX(seq) latest FROM journal_text_tail WHERE session_id=? AND epoch=? AND item_id=?'
        )
        .get(sessionId, head.epoch, reply.item_id)?.latest
    : null
  return {
    sessionId,
    lastMessageAt:
      typeof observed === 'number' && Number.isSafeInteger(observed) && observed >= 0
        ? observed
        : null,
    latestReplyRevision: reply
      ? createHash('sha256')
          .update(
            JSON.stringify([
              sessionId,
              head.epoch,
              head.context_boundary,
              reply.item_id,
              reply.revision,
              tail ?? null
            ])
          )
          .digest('hex')
      : null
  }
}
