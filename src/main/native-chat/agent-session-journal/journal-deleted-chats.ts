// A deleted chat's tombstone, written in the commit that forgets its records and kept for good: Orca
// never lists, resumes or adopts its agent conversations again. The transcripts stay the CLI's own.
import { isProviderHistoryChange } from '../../../shared/agent-session/chat-deletion/orca-chat-delete'
import type Database from '../../sqlite/sync-database'
import type { DeletedChat } from '../chat-deletion/deleted-chats'

const DELETED_CHAT_KEY = 'chat.deleted:'
const DELETED_CHAT_KEY_END = 'chat.deleted;'

export function writeDeletedChat(db: Database.Database, chat: DeletedChat): void {
  db.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
    `${DELETED_CHAT_KEY}${chat.chatId}`,
    JSON.stringify(chat)
  )
}

export function journalHasDeletedProviderConversation(
  db: Database.Database,
  provider: string,
  providerSessionId: string
): boolean {
  return !!db
    .prepare(`SELECT 1 FROM agent_session_store_meta AS tombstone,
        json_each(CASE WHEN json_valid(tombstone.value) THEN tombstone.value ELSE '{}' END, '$.conversations') AS conversation
        WHERE tombstone.key >= ? AND tombstone.key < ?
          AND CASE WHEN conversation.type = 'object'
            THEN json_extract(conversation.value, '$.provider') = ?
              AND json_extract(conversation.value, '$.providerSessionId') = ? COLLATE NOCASE
            ELSE 0 END
        LIMIT 1`)
    .get(DELETED_CHAT_KEY, DELETED_CHAT_KEY_END, provider, providerSessionId)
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
    .all(DELETED_CHAT_KEY, DELETED_CHAT_KEY_END)
    .flatMap((row) => {
      try {
        const value: unknown = JSON.parse(String(row.value))
        if (!isDeletedChat(value)) {
          return []
        }
        // Every readable tombstone still hides the chat even if its provider action is unreadable.
        const { providerAction, ...chat } = value
        return [{ ...chat, ...(isProviderHistoryChange(providerAction) ? { providerAction } : {}) }]
      } catch {
        return []
      }
    })
}
