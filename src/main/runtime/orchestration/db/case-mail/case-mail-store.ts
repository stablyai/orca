// Case mail: one chat reserved per case and bot, the action mail already dispatched for a case,
// and the irreversible strict-routing opt-in. Created on every open; no data migration is needed.
import type { OrchestrationDb } from '../orchestration-db'

export const CASE_MAIL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS case_chats (
  case_id    TEXT NOT NULL,
  bot_id     TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE,
  opened     INTEGER NOT NULL DEFAULT 0 CHECK (opened IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (case_id, bot_id)
);
CREATE TABLE IF NOT EXISTS case_actions (
  case_id     TEXT NOT NULL,
  from_bot_id TEXT NOT NULL,
  to_bot_id   TEXT NOT NULL,
  action_id   TEXT NOT NULL,
  message_id  TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (case_id, from_bot_id, to_bot_id, action_id)
);
CREATE TABLE IF NOT EXISTS case_mail_mode (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  strict    INTEGER NOT NULL CHECK (strict IN (0, 1))
);
`

export type CaseChatBinding = { caseId: string; botId: string }

/** The chat reserved for this case and bot, if any. */
export function getCaseChat(
  this: OrchestrationDb,
  caseId: string,
  botId: string
): string | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the case_chats schema pins session_id as TEXT.
  const row = this.db
    .prepare('SELECT session_id FROM case_chats WHERE case_id = ? AND bot_id = ?')
    .get(caseId, botId) as { session_id: string } | undefined
  return row?.session_id
}

/** Binds a chat to this case and bot once; later calls return the first binding. A chat already
 *  bound elsewhere fails instead of being rebound. */
export function reserveCaseChat(
  this: OrchestrationDb,
  caseId: string,
  botId: string,
  sessionId: string
): string {
  this.db
    .prepare(
      `INSERT INTO case_chats (case_id, bot_id, session_id) VALUES (?, ?, ?)
       ON CONFLICT(case_id, bot_id) DO NOTHING`
    )
    .run(caseId, botId, sessionId)
  const stored = this.getCaseChat(caseId, botId)
  if (stored === undefined) {
    throw new Error(`case chat for ${caseId}/${botId} was not stored`)
  }
  return stored
}

/** The case and bot a chat is reserved for. */
export function getCaseBinding(
  this: OrchestrationDb,
  sessionId: string
): CaseChatBinding | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the case_chats schema pins both keys as TEXT.
  const row = this.db
    .prepare('SELECT case_id, bot_id FROM case_chats WHERE session_id = ?')
    .get(sessionId) as { case_id: string; bot_id: string } | undefined
  return row ? { caseId: row.case_id, botId: row.bot_id } : undefined
}

/** An opened chat must never be recreated if its session record subsequently goes away. */
export function isCaseChatOpened(this: OrchestrationDb, sessionId: string): boolean {
  return (
    this.db
      .prepare('SELECT 1 FROM case_chats WHERE session_id = ? AND opened = 1')
      .get(sessionId) !== undefined
  )
}

export function markCaseChatOpened(this: OrchestrationDb, sessionId: string): void {
  this.db.prepare('UPDATE case_chats SET opened = 1 WHERE session_id = ?').run(sessionId)
}

/** The message already sent for this action, if any. */
export function getCaseAction(
  this: OrchestrationDb,
  caseId: string,
  fromBotId: string,
  toBotId: string,
  actionId: string
): string | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the case_actions schema pins message_id as TEXT.
  const row = this.db
    .prepare(
      `SELECT message_id FROM case_actions
       WHERE case_id = ? AND from_bot_id = ? AND to_bot_id = ? AND action_id = ?`
    )
    .get(caseId, fromBotId, toBotId, actionId) as { message_id: string } | undefined
  return row?.message_id
}

/** Records an action's mail in the transaction storing that mail; a repeated action or message
 *  fails the write rather than storing duplicate mail. */
export function recordCaseAction(
  this: OrchestrationDb,
  caseId: string,
  fromBotId: string,
  toBotId: string,
  actionId: string,
  messageId: string
): void {
  this.db
    .prepare(
      `INSERT INTO case_actions
         (case_id, from_bot_id, to_bot_id, action_id, message_id)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(caseId, fromBotId, toBotId, actionId, messageId)
}

export function isCaseMailStrict(this: OrchestrationDb): boolean {
  const row = this.db.prepare('SELECT strict FROM case_mail_mode WHERE singleton = 1').get()
  return row?.strict === 1
}

/** Irreversible: strict routing stays on once enabled. */
export function enableCaseMailStrict(this: OrchestrationDb): void {
  this.db
    .prepare(
      `INSERT INTO case_mail_mode (singleton, strict) VALUES (1, 1)
       ON CONFLICT(singleton) DO UPDATE SET strict = 1`
    )
    .run()
}

export type CaseMailStoreMethods = {
  getCaseChat: typeof getCaseChat
  reserveCaseChat: typeof reserveCaseChat
  getCaseBinding: typeof getCaseBinding
  isCaseChatOpened: typeof isCaseChatOpened
  markCaseChatOpened: typeof markCaseChatOpened
  getCaseAction: typeof getCaseAction
  recordCaseAction: typeof recordCaseAction
  isCaseMailStrict: typeof isCaseMailStrict
  enableCaseMailStrict: typeof enableCaseMailStrict
}

export function attachCaseMailStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getCaseChat,
    reserveCaseChat,
    getCaseBinding,
    isCaseChatOpened,
    markCaseChatOpened,
    getCaseAction,
    recordCaseAction,
    isCaseMailStrict,
    enableCaseMailStrict
  })
}
