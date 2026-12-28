import { agentVerdictDisplayMark } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { isAgentNeedsInputAlert } from '#shared/notifications/mobile-push-alert'
import type { NotificationEventSource } from '#shared/notifications/notification-settings-types'
import type { AppState } from '@/store/types'
import type { AgentAttentionUnreadWrite } from './agent-attention-policy'

type QuietTurnEndState = Pick<AppState, 'settings' | 'agentStatusByPaneKey' | 'acknowledgeAgents'>

/** With unread kept for turns that need the person, one that finished without failing is not one of them. */
function endsQuietly(state: QuietTurnEndState, paneKey: string | null): boolean {
  const entry = paneKey === null ? undefined : state.agentStatusByPaneKey.get(paneKey)
  return (
    state.settings?.notifications?.unreadOnlyWhenAgentNeedsInput === true &&
    !(entry && agentVerdictDisplayMark(entry) === 'failed')
  )
}

/** A quiet turn is born read, unless a hook asked for the person on it. */
export function readQuietTurnEnd(state: QuietTurnEndState, paneKey: string): void {
  if (endsQuietly(state, paneKey) && !state.agentStatusByPaneKey.get(paneKey)?.userAttention) {
    // No journal read: the chat's own banner still follows its toggle.
    state.acknowledgeAgents([paneKey], [])
  }
}

/** Marks a settled turn or request unread, unless the turn ended quietly. */
export function writeAttentionUnread(
  state: QuietTurnEndState & Pick<AppState, 'markAgentAttentionUnread'>,
  write: AgentAttentionUnreadWrite,
  source: NotificationEventSource,
  agentState: string | undefined
): void {
  const onlyEnded = source === 'agent-task-complete' && !isAgentNeedsInputAlert(source, agentState)
  if (!onlyEnded || !endsQuietly(state, write.subjectKey)) {
    state.markAgentAttentionUnread(write)
  } else if (write.subjectKey !== null) {
    readQuietTurnEnd(state, write.subjectKey)
  }
}
