// How the owner organizes a bot's chats in the sidebar: pins now. Keyed by the chat's /clear root, so a
// cleared chat keeps its place. `orchestration reset` never touches it: it is the owner's sidebar
// organization, not orchestration work; deleting the bot removes it.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_CHAT_PLACEMENTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_chat_placements (
  session_id     TEXT PRIMARY KEY,
  bot_id         TEXT NOT NULL,
  opened_by_mail INTEGER NOT NULL DEFAULT 0,
  folder_id      TEXT NULL,
  pinned_at      INTEGER NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_chat_placements_bot ON bot_chat_placements(bot_id);
`

/** Pins or unpins one chat by its /clear root. A row left holding nothing is removed. */
export function setBotChatPinned(
  this: OrchestrationDb,
  botId: string,
  sessionId: string,
  pinned: boolean,
  now: number
): void {
  if (pinned) {
    this.db
      .prepare(
        `INSERT INTO bot_chat_placements (session_id, bot_id, pinned_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET bot_id = excluded.bot_id,
           pinned_at = COALESCE(bot_chat_placements.pinned_at, excluded.pinned_at),
           updated_at = excluded.updated_at`
      )
      .run(sessionId, botId, now, now)
    return
  }
  this.db
    .prepare(
      'UPDATE bot_chat_placements SET pinned_at = NULL, updated_at = ? WHERE session_id = ? AND bot_id = ?'
    )
    .run(now, sessionId, botId)
  this.db
    .prepare(
      `DELETE FROM bot_chat_placements WHERE session_id = ? AND pinned_at IS NULL
         AND opened_by_mail = 0 AND folder_id IS NULL`
    )
    .run(sessionId)
}

/** The bot's pinned chats by /clear root, in one read. */
export function listPinnedBotChats(this: OrchestrationDb, botId: string): Set<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session_id is TEXT PRIMARY KEY.
  const rows = this.db
    .prepare(
      'SELECT session_id FROM bot_chat_placements WHERE bot_id = ? AND pinned_at IS NOT NULL'
    )
    .all(botId) as { session_id: string }[]
  return new Set(rows.map((row) => row.session_id))
}

/** Whether any of `sessionIds` (a chat's root, live session and asked id) is a pinned chat of the bot. */
export function isBotChatPinned(
  this: OrchestrationDb,
  botId: string,
  sessionIds: readonly string[]
): boolean {
  if (sessionIds.length === 0) {
    return false
  }
  return (
    this.db
      .prepare(
        `SELECT 1 FROM bot_chat_placements WHERE bot_id = ? AND pinned_at IS NOT NULL
           AND session_id IN (SELECT value FROM json_each(?)) LIMIT 1`
      )
      .get(botId, JSON.stringify(sessionIds)) !== undefined
  )
}

/** Removes a deleted bot's organization: every row it owns, and any row keyed by its sessions. */
export function deleteBotChatOrganization(
  this: OrchestrationDb,
  botId: string,
  sessionIds: readonly string[]
): number {
  return Number(
    this.db
      .prepare(
        `DELETE FROM bot_chat_placements
         WHERE bot_id = ? OR session_id IN (SELECT value FROM json_each(?))`
      )
      .run(botId, JSON.stringify(sessionIds)).changes
  )
}

export type BotChatOrganizationMethods = {
  setBotChatPinned: typeof setBotChatPinned
  listPinnedBotChats: typeof listPinnedBotChats
  isBotChatPinned: typeof isBotChatPinned
  deleteBotChatOrganization: typeof deleteBotChatOrganization
}

export function attachBotChatOrganizationStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    setBotChatPinned,
    listPinnedBotChats,
    isBotChatPinned,
    deleteBotChatOrganization
  })
}
