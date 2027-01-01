// Whom a person shared one of their chats with a bot with. Apart from whom the chat acts for, which is
// written once and never changes. Keyed by the chat's /clear root, so a cleared chat stays shared.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type Database from '../../../../sqlite/sync-database'

export const BOT_CHAT_SHARE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_chat_shares (
  session_id  TEXT PRIMARY KEY,
  bot_id      TEXT NOT NULL,
  shared_with TEXT NOT NULL
);
`

const SharedWith = lazyZodSchema(() =>
  z.object({
    /** Whoever has the bot, later ones too. */
    everyone: z.boolean(),
    accountIds: z.array(z.string()),
    /** Who of them has opened it since; for the others it is new. */
    openedBy: z.array(z.string()).optional()
  })
)
export type BotChatShare = z.infer<typeof SharedWith>

export const NOT_SHARED: BotChatShare = { everyone: false, accountIds: [] }

export const chatSharedWith = (share: BotChatShare | undefined, accountId: string): boolean =>
  share !== undefined && (share.everyone || share.accountIds.includes(accountId))

type ShareRow = { session_id: string; bot_id: string; shared_with: string }

function parseShare(row: ShareRow): BotChatShare {
  try {
    return SharedWith.parse(JSON.parse(row.shared_with))
  } catch {
    // An unreadable record lets nobody in.
    return NOT_SHARED
  }
}

export class BotChatShareStore {
  /** Who lost which chat since this computer started; nobody hears of it later than that. */
  private readonly lost = new Set<string>()

  constructor(private readonly db: Database.Database) {}

  noteWhoLost(sessionId: string, who: Record<'gained' | 'lost', readonly string[]>): void {
    who.gained.forEach((accountId) => this.lost.delete(`${sessionId}\0${accountId}`))
    who.lost.forEach((accountId) => this.lost.add(`${sessionId}\0${accountId}`))
  }

  wasTakenBackFrom(accountId: string, sessionId: string): boolean {
    return this.lost.has(`${sessionId}\0${accountId}`)
  }

  /** The shared ones among these chats. */
  listBotChatShares(sessionIds: readonly string[]): Map<string, BotChatShare> {
    if (sessionIds.length === 0) {
      return new Map()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema above pins every column as TEXT.
    const rows = this.db
      .prepare('SELECT * FROM bot_chat_shares WHERE session_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(sessionIds)) as ShareRow[]
    return new Map(rows.map((row) => [row.session_id, parseShare(row)]))
  }

  /** Every shared chat, with its bot. */
  listEveryBotChatShare(): { botId: string; sessionId: string; share: BotChatShare }[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    const rows = this.db.prepare('SELECT * FROM bot_chat_shares').all() as ShareRow[]
    return rows.map((row) => ({
      botId: row.bot_id,
      sessionId: row.session_id,
      share: parseShare(row)
    }))
  }

  setBotChatShare(botId: string, sessionId: string, share: BotChatShare): void {
    if (!share.everyone && share.accountIds.length === 0) {
      this.db.prepare('DELETE FROM bot_chat_shares WHERE session_id = ?').run(sessionId)
      return
    }
    this.db
      .prepare(
        'INSERT OR REPLACE INTO bot_chat_shares (session_id, bot_id, shared_with) VALUES (?, ?, ?)'
      )
      .run(sessionId, botId, JSON.stringify(share))
  }

  deleteBotChatShares(botId: string): void {
    this.db.prepare('DELETE FROM bot_chat_shares WHERE bot_id = ?').run(botId)
  }
}
