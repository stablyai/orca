import { recentChatAgentRestarts } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { ChatAgentWatchdogPane, ChatAgentWatchdogRecord } from './chat-agent-watchdog-types'

/** The record of an agent seen running in its pane; null when the record already says exactly that. */
export function nextRunningChatAgentRecord(
  pane: ChatAgentWatchdogPane,
  record: ChatAgentWatchdogRecord | undefined,
  now: number
): ChatAgentWatchdogRecord | null {
  // A path or recipe is carried forward only with its own session: never a predecessor's under a successor's ID.
  const inherited =
    !pane.sessionId || pane.sessionId === record?.state.sessionId ? record : undefined
  const transcriptPath = pane.transcriptPath ?? inherited?.state.transcriptPath
  const next: ChatAgentWatchdogRecord = {
    seenPtyId: pane.ptyId,
    launchConfig: pane.launchConfig ?? inherited?.launchConfig,
    state: {
      phase: 'running',
      agent: pane.agent,
      sessionId: pane.sessionId ?? record?.state.sessionId ?? null,
      ...(transcriptPath ? { transcriptPath } : {}),
      attempts: recentChatAgentRestarts(record?.state.attempts ?? [], now)
    }
  }
  const unchanged =
    record?.state.phase === 'running' &&
    record.seenPtyId === next.seenPtyId &&
    record.state.sessionId === next.state.sessionId &&
    record.state.transcriptPath === next.state.transcriptPath &&
    record.launchConfig === next.launchConfig
  return unchanged ? null : next
}

export function withChatAgentState(
  record: ChatAgentWatchdogRecord,
  patch: Partial<ChatAgentWatchdogRecord['state']>
): ChatAgentWatchdogRecord {
  return { ...record, state: { ...record.state, ...patch } }
}
