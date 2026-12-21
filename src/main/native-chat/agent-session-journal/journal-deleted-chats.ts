// A deleted chat's tombstone, written in the commit that forgets its records and kept for good: Orca
// never lists, resumes or adopts its agent conversations again. The transcripts stay the CLI's own.
import type Database from '../../sqlite/sync-database'
import type { DeletedChat } from '../chat-deletion/deleted-chats'

const DELETED_CHAT_KEY = 'chat.deleted:'
const DELETED_CHAT_END = `${DELETED_CHAT_KEY.slice(0, -1)};`

type WriterDeletedSessions = {
  /** Session IDs of tombstones committed before this writer wrote any, read once on first use. */
  committed?: Set<string>
  /** Session ID to the keys of tombstones this writer wrote, checked in the asking transaction. */
  written: Map<string, Set<string>>
}
const writers = new WeakMap<Database.Database, WriterDeletedSessions>()

const writerSessions = (db: Database.Database): WriterDeletedSessions => {
  let sessions = writers.get(db)
  if (!sessions) {
    sessions = { written: new Map() }
    writers.set(db, sessions)
  }
  return sessions
}

/** Whether a tombstone names this session, as this writer's transaction sees it. */
export function journalDeletedSession(db: Database.Database, sessionId: string): boolean {
  const sessions = writerSessions(db)
  sessions.committed ??= readDeletedSessionIds(db, sessions.written)
  if (sessions.committed.has(sessionId)) {
    return true
  }
  const keys = sessions.written.get(sessionId)
  if (!keys) {
    return false
  }
  // A rolled-back write may leave no row or another lineage's row, so ask the visible tombstone.
  const read = db.prepare(
    `SELECT CASE WHEN json_valid(value) THEN value -> '$.sessionIds' END AS ids
    FROM agent_session_store_meta WHERE key = ?`
  )
  for (const key of keys) {
    const ids = read.get(key)?.ids
    const value: unknown = typeof ids === 'string' ? JSON.parse(ids) : null
    if (isStringArray(value) && value.includes(sessionId)) {
      return true
    }
  }
  return false
}

export function writeDeletedChat(db: Database.Database, chat: DeletedChat): void {
  const key = `${DELETED_CHAT_KEY}${chat.chatId}`
  db.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
    key,
    JSON.stringify(chat)
  )
  const { written } = writerSessions(db)
  for (const sessionId of chat.sessionIds) {
    const keys = written.get(sessionId) ?? new Set<string>()
    written.set(sessionId, keys.add(key))
  }
}

// Only session IDs; tombstones this writer wrote may yet roll back, so they are checked by key.
function readDeletedSessionIds(
  db: Database.Database,
  written: ReadonlyMap<string, ReadonlySet<string>>
): Set<string> {
  const writtenKeys = new Set([...written.values()].flatMap((keys) => [...keys]))
  const ids = new Set<string>()
  for (const row of db
    .prepare(
      `SELECT key, CASE WHEN json_valid(value) THEN value -> '$.sessionIds' END AS ids
      FROM agent_session_store_meta WHERE key >= ?1 AND key < ?2`
    )
    .all(DELETED_CHAT_KEY, DELETED_CHAT_END)) {
    const value: unknown = typeof row.ids === 'string' ? JSON.parse(row.ids) : null
    if (!writtenKeys.has(String(row.key)) && isStringArray(value)) {
      value.forEach((id) => ids.add(id))
    }
  }
  return ids
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

function isDeletedChat(value: unknown): value is DeletedChat {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const chat: Partial<Record<keyof DeletedChat, unknown>> = value
  return (
    typeof chat.chatId === 'string' &&
    isStringArray(chat.sessionIds) &&
    Array.isArray(chat.conversations) &&
    chat.conversations.every(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'provider' in entry &&
        typeof entry.provider === 'string' &&
        'providerSessionId' in entry &&
        typeof entry.providerSessionId === 'string'
    )
  )
}

/** Every tombstone; an unreadable row is skipped, never guessed at. */
export function readDeletedChats(db: Database.Database): DeletedChat[] {
  // A read-only open of a newer build's database may lack the table; it then holds no tombstones.
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_session_store_meta'")
      .get()
  ) {
    return []
  }
  return db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key>=?1 AND key<?2')
    .all(DELETED_CHAT_KEY, DELETED_CHAT_END)
    .flatMap((row) => {
      try {
        const value: unknown = JSON.parse(String(row.value))
        return isDeletedChat(value) ? [value] : []
      } catch {
        return []
      }
    })
}
