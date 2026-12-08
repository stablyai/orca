import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

type LaunchAccountStore = {
  getLaunchClaudeAccount(sessionId: string): string | null
  recordLaunchClaudeAccount(sessionId: string, accountId: string): void
}

/** The account chat `sessionId` was started on, read by its /clear root so a cleared chat keeps it. */
export function launchClaudeAccountOf(
  db: Pick<LaunchAccountStore, 'getLaunchClaudeAccount'> | null,
  sessionId: string
): string | null {
  if (!db) {
    return null
  }
  return db.getLaunchClaudeAccount(createChatOrcaSessionIdResolver()(sessionId))
}

/** Bind a new chat to `accountId` before it first launches, so its first launch and every relaunch
 *  run there. A new chat is its own /clear root; a chat that already exists keeps its account.
 *  Call `confirmLaunchClaudeAccount` once the create succeeds. */
export function bindLaunchClaudeAccount(
  db: Pick<LaunchAccountStore, 'recordLaunchClaudeAccount'>,
  sessionId: string,
  accountId: string
): void {
  const existing = getStructuredAgentSessionHost()?.deps.store.selectWritableRecord(sessionId)
  if (existing && existing.kind !== 'missing') {
    return
  }
  db.recordLaunchClaudeAccount(sessionId, accountId)
}

/** After a successful create: the create that made the chat owns its account, even if a concurrent
 *  create of the same id bound another one before it lost. */
export function confirmLaunchClaudeAccount(
  db: Pick<LaunchAccountStore, 'recordLaunchClaudeAccount'>,
  sessionId: string,
  accountId: string | undefined
): void {
  if (accountId) {
    db.recordLaunchClaudeAccount(sessionId, accountId)
  }
}
