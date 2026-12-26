import type Database from '../../../sqlite/sync-database'

/**
 * Whether a cleanup may delete the chat now: its rows are in this store (`copied`), it never had
 * any (`absent`), or an older Orca's copy of it is still being converted (`pending`).
 */
export function readJournalChatCopyState(
  db: Database.Database,
  sessionId: string
): 'copied' | 'absent' | 'pending' {
  const row = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?').get(sessionId)
  return !row ? 'absent' : row.epoch === null ? 'pending' : 'copied'
}
