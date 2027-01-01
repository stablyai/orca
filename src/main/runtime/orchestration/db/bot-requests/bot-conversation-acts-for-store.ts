// Who each bot conversation acts for, written once when it starts and never changed after: turns end,
// runs finish and Orca restarts, and the conversation still acts for the same people. Keyed by the
// conversation's /clear root, so a cleared chat keeps it.
import type Database from '../../../../sqlite/sync-database'
import {
  OWNER_ACTS_FOR,
  type AutomationTriggeredBy,
  type BotRequestAsker
} from '#shared/bots/access/bot-acts-for'

export const BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_conversation_acts_for (
  session_id   TEXT PRIMARY KEY,
  acts_for     TEXT NOT NULL,
  triggered_by TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  list_holder  TEXT,
  automation_id TEXT,
  new_chat_id TEXT
);
`

export type BotConversationActsFor = {
  actsFor: BotRequestAsker[]
  /** What started an automation's conversation, for the record. */
  triggeredBy?: AutomationTriggeredBy
  /** The list its tab is in, named by who made it: a chat the owner made in a teammate's workspace,
   *  or one a teammate's request made (`teammate:<agent>:<account>`). Absent, its tab follows `actsFor`. */
  listHolder?: string
  /** The automation whose run started the conversation; it outlives the run's place in the history. */
  automationId?: string
  /** A first message owns this empty chat until it arrives, even across a host restart. */
  newChatId?: string
}

type ActsForRow = {
  session_id: string
  acts_for: string
  triggered_by: string | null
  list_holder: string | null
  automation_id: string | null
  new_chat_id: string | null
}

function parseActsForRow(row: ActsForRow): BotConversationActsFor {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only recordBotConversationActsFor writes these columns.
    const actsFor = JSON.parse(row.acts_for) as BotRequestAsker[]
    return {
      actsFor,
      ...(row.triggered_by
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
          { triggeredBy: JSON.parse(row.triggered_by) as AutomationTriggeredBy }
        : {}),
      ...(row.list_holder ? { listHolder: row.list_holder } : {}),
      ...(row.automation_id ? { automationId: row.automation_id } : {}),
      ...(row.new_chat_id ? { newChatId: row.new_chat_id } : {})
    }
  } catch {
    // An unreadable record names no one, which no check lets through.
    return { actsFor: [{ kind: 'unknown' }] }
  }
}

export class BotConversationActsForStore {
  constructor(private readonly db: Database.Database) {}

  /** The first record wins: a conversation's acts-for is set when it starts. */
  recordBotConversationActsFor(sessionId: string, record: BotConversationActsFor): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO bot_conversation_acts_for (session_id, acts_for, triggered_by, list_holder, automation_id, new_chat_id)
       VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        JSON.stringify(record.actsFor),
        record.triggeredBy ? JSON.stringify(record.triggeredBy) : null,
        record.listHolder ?? null,
        record.automationId ?? null,
        record.newChatId ?? null
      )
  }

  getBotConversationActsFor(sessionId: string): BotConversationActsFor | undefined {
    return this.listBotConversationActsFor([sessionId]).get(sessionId)
  }

  /** Only work-person reads can treat a record for the owner alone as absent. */
  listBotConversationActsFor(
    sessionIds: readonly string[],
    purpose?: 'work-person'
  ): Map<string, BotConversationActsFor> {
    const omit = purpose === 'work-person' ? JSON.stringify(OWNER_ACTS_FOR) : null
    return new Map(
      this.rows(sessionIds, omit, 0).map((row) => [row.session_id, parseActsForRow(row)])
    )
  }

  /** The automation that started each conversation, without parsing whom any of them acts for. */
  listBotConversationAutomationIds(sessionIds: readonly string[]): Map<string, string> {
    const rows = this.rows(sessionIds, null, 1)
    return new Map(rows.map((row) => [row.session_id, row.automation_id ?? '']))
  }

  private rows(sessionIds: readonly string[], omit: string | null, automated: 0 | 1): ActsForRow[] {
    if (sessionIds.length === 0) {
      return []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema above pins every column as TEXT.
    return this.db
      .prepare(`SELECT session_id, acts_for, triggered_by, list_holder, automation_id, new_chat_id FROM bot_conversation_acts_for
       WHERE session_id IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR acts_for <> ?2)
         AND (?3 = 0 OR automation_id <> '')`)
      .all(JSON.stringify(sessionIds), omit, automated) as ActsForRow[]
  }

  /** Removes acts-for rows for a deleted bot's sessions and teammate tab lists. */
  deleteBotConversationActsFor(input: {
    sessionIds?: readonly string[]
    listHolderPrefix?: string
  }): number {
    let deleted = 0
    if (input.sessionIds && input.sessionIds.length > 0) {
      deleted += Number(
        this.db
          .prepare(
            'DELETE FROM bot_conversation_acts_for WHERE session_id IN (SELECT value FROM json_each(?))'
          )
          .run(JSON.stringify(input.sessionIds)).changes
      )
    }
    if (input.listHolderPrefix) {
      const prefix = input.listHolderPrefix
      const upper = `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`
      deleted += Number(
        this.db
          .prepare(
            'DELETE FROM bot_conversation_acts_for WHERE list_holder >= ? AND list_holder < ?'
          )
          .run(prefix, upper).changes
      )
    }
    return deleted
  }
}
