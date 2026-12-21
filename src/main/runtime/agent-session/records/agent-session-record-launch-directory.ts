import { claudeAccountLoginGainedOrganization } from '../../../../shared/agent-accounts/claude/claude-chat-account'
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

/** First pin wins: a chat keeps the Claude account it started under. That account's login is
 *  completed once, when its organization becomes known. */
export function pinAgentSessionRecordClaudeAccount(
  record: AgentSessionRecord,
  { claudeAccount, claudeAccountLogin }: { claudeAccount: string; claudeAccountLogin?: string },
  now: number
): AgentSessionRecord {
  const first = record.claudeAccount === undefined
  const completes =
    record.claudeAccount === claudeAccount &&
    claudeAccountLogin !== undefined &&
    claudeAccountLoginGainedOrganization(record.claudeAccountLogin, claudeAccountLogin)
  return first || completes
    ? {
        ...record,
        claudeAccount,
        ...(claudeAccountLogin ? { claudeAccountLogin } : {}),
        updatedAt: now
      }
    : record
}

/** A fork keeps its source chat's Claude account, saved here so it survives the source's deletion. */
export function withForkSourceClaudeAccount(
  record: AgentSessionRecord,
  records: ReadonlyMap<string, AgentSessionRecord>
): AgentSessionRecord {
  const source = record.forkedFrom && records.get(record.forkedFrom.sessionId)
  return source?.claudeAccount
    ? pinAgentSessionRecordClaudeAccount(
        record,
        { ...source, claudeAccount: source.claudeAccount },
        record.updatedAt
      )
    : record
}

/** Floating chats pin their folder because settings can move it; a chat adopted from a sub-folder
 *  pins that folder. Other chats resolve their workspace id. */
export function agentSessionPinnedLaunchDirectory(
  record: Pick<AgentSessionRecord, 'launchDirectory'>
): string | undefined {
  return record.launchDirectory
}
