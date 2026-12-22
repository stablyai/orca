import { claudeChatAccountFollowsLogin } from '../../../../shared/agent-accounts/claude/claude-chat-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** First pin wins: resolving workspace settings again must not silently move an existing conversation. */
export function pinAgentSessionRecordLaunchDirectory(
  record: AgentSessionRecord,
  launchDirectory: string,
  now: number
): AgentSessionRecord {
  if (record.launchDirectory !== undefined) {
    return record
  }
  return { ...record, launchDirectory, updatedAt: now }
}

/** First pin wins: a chat keeps the Claude account it started under, and follows only that
 *  account's login: completed with its organization, or saved again under a new id. */
export function pinAgentSessionRecordClaudeAccount(
  record: AgentSessionRecord,
  next: { claudeAccount: string; claudeAccountLogin?: string },
  now: number
): AgentSessionRecord {
  return record.claudeAccount === undefined || claudeChatAccountFollowsLogin(record, next)
    ? {
        ...record,
        claudeAccount: next.claudeAccount,
        ...(next.claudeAccountLogin ? { claudeAccountLogin: next.claudeAccountLogin } : {}),
        updatedAt: now
      }
    : record
}

/** Floating chats pin their folder because settings can move it; a chat adopted from a sub-folder
 *  pins that folder. Other chats resolve their workspace id. */
export function agentSessionPinnedLaunchDirectory(
  record: Pick<AgentSessionRecord, 'launchDirectory'>
): string | undefined {
  return record.launchDirectory
}
