import type Database from '../../../sqlite/sync-database'

// Session History reads this to keep a moved chat's journal row when its native row is out of scope.
const MOVED_CHAT_PREFIX = 'journal.moved-chat:'

export function markJournalChatMoved(db: Database.Database, sessionId: string, at: number): void {
  db.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
    `${MOVED_CHAT_PREFIX}${sessionId}`,
    String(at)
  )
}
