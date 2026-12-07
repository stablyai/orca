import type Database from '../../sqlite/sync-database'

/** Chats whose current history holds a message by this id, sent or queued. No index leads with it:
 *  callers read this once per run Orca lost track of, never per message. */
export function readMessageChats(db: Database.Database, messageId: string): string[] {
  const current = 'JOIN journal_chat_state c ON c.session_id=r.session_id AND c.epoch=r.epoch'
  return db
    .prepare(
      `SELECT r.session_id FROM journal_submission_attempts r ${current} WHERE r.message_id=?1 AND r.current=1
      UNION SELECT r.session_id FROM journal_queue_cards r ${current} WHERE r.message_id=?1`
    )
    .all(messageId)
    .map((row) => String(row.session_id))
}

/** A cleanup can forget a chat whose history is copied or absent. Pending copies still hold it. */
export function readJournalChatCopyState(
  db: Database.Database,
  sessionId: string
): 'copied' | 'absent' | 'pending' {
  const row = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?').get(sessionId)
  return !row ? 'absent' : row.epoch === null ? 'pending' : 'copied'
}
