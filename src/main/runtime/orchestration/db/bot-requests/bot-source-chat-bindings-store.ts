// Maps each (bot, scope, source session) tuple to its bound side chat for `per_source_session` routing.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_SOURCE_CHAT_BINDINGS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_source_chat_bindings (
  bot_id          TEXT NOT NULL,
  scope_key       TEXT NOT NULL,
  source_key      TEXT NOT NULL,
  chat_session_id TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (bot_id, scope_key, source_key)
);
`

export type BotSourceChatBindingKey = {
  botId: string
  scopeKey: string
  sourceKey: string
}

export function getBotSourceChatBinding(
  this: OrchestrationDb,
  key: BotSourceChatBindingKey
): string | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat_session_id is NOT NULL TEXT.
  const row = this.db
    .prepare(
      `SELECT chat_session_id
         FROM bot_source_chat_bindings
        WHERE bot_id = ? AND scope_key = ? AND source_key = ?`
    )
    .get(key.botId, key.scopeKey, key.sourceKey) as { chat_session_id: string } | undefined
  return row?.chat_session_id
}

export function upsertBotSourceChatBinding(
  this: OrchestrationDb,
  key: BotSourceChatBindingKey,
  chatSessionId: string
): void {
  this.db
    .prepare(
      `INSERT INTO bot_source_chat_bindings (bot_id, scope_key, source_key, chat_session_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(bot_id, scope_key, source_key)
       DO UPDATE SET chat_session_id = excluded.chat_session_id, updated_at = datetime('now')`
    )
    .run(key.botId, key.scopeKey, key.sourceKey, chatSessionId)
}

export function deleteBotSourceChatBindingsByBot(this: OrchestrationDb, botId: string): number {
  return Number(
    this.db.prepare('DELETE FROM bot_source_chat_bindings WHERE bot_id = ?').run(botId).changes
  )
}

export type BotSourceChatBindingsMethods = {
  getBotSourceChatBinding: typeof getBotSourceChatBinding
  upsertBotSourceChatBinding: typeof upsertBotSourceChatBinding
  deleteBotSourceChatBindingsByBot: typeof deleteBotSourceChatBindingsByBot
}

export function attachBotSourceChatBindingsStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getBotSourceChatBinding,
    upsertBotSourceChatBinding,
    deleteBotSourceChatBindingsByBot
  })
}
