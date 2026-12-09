// Who each bot conversation acts for, written once when it starts and never changed after: turns end,
// runs finish and Orca restarts, and the conversation still acts for the same people. Keyed by the
// conversation's /clear root, so a cleared chat keeps it.
import type {
  AutomationTriggeredBy,
  BotRequestAsker
} from '../../../../../shared/bots/bot-acts-for'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_conversation_acts_for (
  session_id   TEXT PRIMARY KEY,
  acts_for     TEXT NOT NULL,
  triggered_by TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  list_holder  TEXT,
  creation_origin TEXT
);
`

export type BotChatCreationOrigin = 'manual' | 'task'

export type BotConversationActsFor = {
  actsFor: BotRequestAsker[]
  /** What started an automation's conversation, for the record. */
  triggeredBy?: AutomationTriggeredBy
  /** The list its tab is in, named by who made it: a chat the owner made in a teammate's workspace,
   *  or one a teammate's request made (`teammate:<agent>:<account>`). Absent, its tab follows `actsFor`. */
  listHolder?: string
}

/** The first record wins: a conversation's acts-for is set when it starts. */
export function recordBotConversationActsFor(
  this: OrchestrationDb,
  sessionId: string,
  record: BotConversationActsFor,
  origin?: BotChatCreationOrigin
): void {
  this.db
    .prepare(
      `INSERT OR IGNORE INTO bot_conversation_acts_for (session_id, acts_for, triggered_by, list_holder, creation_origin)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      sessionId,
      JSON.stringify(record.actsFor),
      record.triggeredBy ? JSON.stringify(record.triggeredBy) : null,
      record.listHolder ?? null,
      origin ?? null
    )
}

export function wasBotChatCreatedForTask(
  this: OrchestrationDb,
  rootId: string,
  recordedBackgroundRun = false
): boolean {
  const origin = this.db
    .prepare('SELECT creation_origin FROM bot_conversation_acts_for WHERE session_id = ?')
    .get(rootId)?.creation_origin
  // Only a recorded background run or session-bound worker dispatch proves an unmarked origin.
  return origin == null
    ? recordedBackgroundRun ||
        this.hasRecordedStructuredWorkerSession(rootId, structuredWorkerProcessIncarnation(rootId))
    : origin === 'task'
}

type ActsForRow = {
  session_id: string
  acts_for: string
  triggered_by: string | null
  list_holder: string | null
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
      ...(row.list_holder ? { listHolder: row.list_holder } : {})
    }
  } catch {
    // An unreadable record names no one, which no check lets through.
    return { actsFor: [{ kind: 'unknown' }] }
  }
}

export function getBotConversationActsFor(
  this: OrchestrationDb,
  sessionId: string
): BotConversationActsFor | undefined {
  return listBotConversationActsFor.call(this, [sessionId]).get(sessionId)
}

/** Many conversations' records in one read, by session id; one without a record is absent. */
export function listBotConversationActsFor(
  this: OrchestrationDb,
  sessionIds: readonly string[]
): Map<string, BotConversationActsFor> {
  if (sessionIds.length === 0) {
    return new Map()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema above pins every column as TEXT.
  const rows = this.db
    .prepare(`SELECT session_id, acts_for, triggered_by, list_holder FROM bot_conversation_acts_for
       WHERE session_id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(sessionIds)) as ActsForRow[]
  return new Map(rows.map((row) => [row.session_id, parseActsForRow(row)]))
}

/** Removes acts-for rows for a deleted bot's sessions and teammate tab lists. */
export function deleteBotConversationActsFor(
  this: OrchestrationDb,
  input: { sessionIds?: readonly string[]; listHolderPrefix?: string }
): number {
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
        .prepare('DELETE FROM bot_conversation_acts_for WHERE list_holder >= ? AND list_holder < ?')
        .run(prefix, upper).changes
    )
  }
  return deleted
}

export type BotConversationActsForMethods = {
  recordBotConversationActsFor: typeof recordBotConversationActsFor
  wasBotChatCreatedForTask: typeof wasBotChatCreatedForTask
  getBotConversationActsFor: typeof getBotConversationActsFor
  listBotConversationActsFor: typeof listBotConversationActsFor
  deleteBotConversationActsFor: typeof deleteBotConversationActsFor
}

export function attachBotConversationActsForStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordBotConversationActsFor,
    wasBotChatCreatedForTask,
    getBotConversationActsFor,
    listBotConversationActsFor,
    deleteBotConversationActsFor
  })
}
