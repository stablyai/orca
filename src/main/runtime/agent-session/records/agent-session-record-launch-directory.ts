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

/** Floating chats and chats started or adopted in a subfolder keep their launch folder. */
export function agentSessionPinnedLaunchDirectory(
  record: Pick<AgentSessionRecord, 'launchDirectory'>
): string | undefined {
  return record.launchDirectory
}
