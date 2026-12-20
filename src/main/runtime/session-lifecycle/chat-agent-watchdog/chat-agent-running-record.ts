import { recentChatAgentRestarts } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { ChatAgentWatchdogPane, ChatAgentWatchdogRecord } from './chat-agent-watchdog-types'

/** The record of an agent just seen running, keeping what the pane no longer reports, or null when unchanged. */
export function chatAgentRunningRecord(
  pane: ChatAgentWatchdogPane,
  record: ChatAgentWatchdogRecord | undefined,
  now: number
): ChatAgentWatchdogRecord | null {
  const transcriptPath = pane.transcriptPath ?? record?.state.transcriptPath
  const next: ChatAgentWatchdogRecord = {
    seenPtyId: pane.ptyId,
    launchConfig: pane.launchConfig ?? record?.launchConfig,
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

/** The record of an automatic attempt starting now: counted in the window, with nothing scheduled. */
export function chatAgentStartedRecord(
  record: ChatAgentWatchdogRecord,
  now: number
): ChatAgentWatchdogRecord {
  const attempts = [...recentChatAgentRestarts(record.state.attempts, now), now]
  return { ...record, state: { ...record.state, attempts, nextAttemptAt: undefined } }
}
