// Parent-child nesting between a bot's chats, keyed by each chat's canonical /clear root session id.
import type Database from '../../../../sqlite/sync-database'

export const BOT_CHAT_PARENTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_chat_parents (
  chat_id        TEXT PRIMARY KEY,
  bot_id         TEXT NOT NULL,
  parent_chat_id TEXT NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_chat_parents_bot_id
  ON bot_chat_parents(bot_id);
CREATE INDEX IF NOT EXISTS idx_bot_chat_parents_parent_chat_id
  ON bot_chat_parents(parent_chat_id);
`

type BotChatParentRow = {
  chat_id: string
  bot_id: string
  parent_chat_id: string
}

export class BotChatParentsStore {
  constructor(private readonly db: Database.Database) {}

  /** Sets or clears a bot chat's parent chat id. Passing `null` moves the chat back to top level. */
  setBotChatParent(
    botId: string,
    chatId: string,
    parentChatId: string | null,
    updatedAt = Date.now()
  ): void {
    if (parentChatId === null) {
      this.db.prepare('DELETE FROM bot_chat_parents WHERE chat_id = ?').run(chatId)
      return
    }
    this.db
      .prepare(
        `INSERT INTO bot_chat_parents (chat_id, bot_id, parent_chat_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET
         bot_id = excluded.bot_id,
         parent_chat_id = excluded.parent_chat_id,
         updated_at = excluded.updated_at`
      )
      .run(chatId, botId, parentChatId, updatedAt)
  }

  /** Reads every recorded chat -> parentChatId mapping for one bot. */
  listBotChatParentsForBot(botId: string): Map<string, string> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema pins every column as TEXT.
    const rows = this.db
      .prepare('SELECT chat_id, bot_id, parent_chat_id FROM bot_chat_parents WHERE bot_id = ?')
      .all(botId) as BotChatParentRow[]
    return new Map(rows.map((row) => [row.chat_id, row.parent_chat_id]))
  }

  /** Reads recorded chat -> parentChatId mappings for a set of chat ids in one query. */
  listBotChatParentsByChatIds(chatIds: readonly string[]): Map<string, string> {
    if (chatIds.length === 0) {
      return new Map()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema pins every column as TEXT.
    const rows = this.db
      .prepare(
        `SELECT chat_id, bot_id, parent_chat_id FROM bot_chat_parents
       WHERE chat_id IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify(chatIds)) as BotChatParentRow[]
    return new Map(rows.map((row) => [row.chat_id, row.parent_chat_id]))
  }

  /** Removes all parent-child links belonging to a deleted bot. */
  deleteBotChatParentsForBot(botId: string): number {
    return Number(
      this.db.prepare('DELETE FROM bot_chat_parents WHERE bot_id = ?').run(botId).changes
    )
  }
}
