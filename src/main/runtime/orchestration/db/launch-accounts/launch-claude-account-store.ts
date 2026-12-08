// The saved Claude account a chat was started on with `--account`, written before the chat first
// launches and confirmed once its create succeeds; relaunch, resume and restart keep that account.
// Keyed by the conversation's /clear root, so a cleared chat keeps it.
import type { OrchestrationDb } from '../orchestration-db'

export const LAUNCH_CLAUDE_ACCOUNT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS launch_claude_accounts (
  session_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`

/** The latest record wins. Callers write only while the chat is being created, so a create that
 *  failed leaves nothing a later create of the same id inherits. */
export function recordLaunchClaudeAccount(
  this: OrchestrationDb,
  sessionId: string,
  accountId: string
): void {
  this.db
    .prepare(
      `INSERT INTO launch_claude_accounts (session_id, account_id) VALUES (?, ?)
       ON CONFLICT(session_id) DO UPDATE SET account_id = excluded.account_id`
    )
    .run(sessionId, accountId)
}

export function getLaunchClaudeAccount(this: OrchestrationDb, sessionId: string): string | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema above pins account_id as TEXT NOT NULL.
  const row = this.db
    .prepare(`SELECT account_id FROM launch_claude_accounts WHERE session_id = ?`)
    .get(sessionId) as { account_id: string } | undefined
  return row?.account_id ?? null
}

export type LaunchClaudeAccountMethods = {
  recordLaunchClaudeAccount: typeof recordLaunchClaudeAccount
  getLaunchClaudeAccount: typeof getLaunchClaudeAccount
}

export function attachLaunchClaudeAccountStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { recordLaunchClaudeAccount, getLaunchClaudeAccount })
}
