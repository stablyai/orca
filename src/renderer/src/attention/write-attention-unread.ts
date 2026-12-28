import { isAgentNeedsInputAlert } from '#shared/notifications/mobile-push-alert'
import type { NotificationEventSource } from '#shared/notifications/notification-settings-types'
import type { AppState } from '@/store/types'
import type { AgentAttentionUnreadWrite } from './agent-attention-policy'

/** Marks a settled turn or request unread. With unread kept for requests, a turn that only ended is born read instead,
 *  unless a hook already asked for the person on it. */
export function writeAttentionUnread(
  state: Pick<
    AppState,
    'settings' | 'agentStatusByPaneKey' | 'markAgentAttentionUnread' | 'acknowledgeAgents'
  >,
  write: AgentAttentionUnreadWrite,
  source: NotificationEventSource,
  agentState: string | undefined
): void {
  const onlyEnded = source === 'agent-task-complete' && !isAgentNeedsInputAlert(source, agentState)
  if (!onlyEnded || state.settings?.notifications?.unreadOnlyWhenAgentNeedsInput !== true) {
    state.markAgentAttentionUnread(write)
  } else if (
    write.subjectKey !== null &&
    !state.agentStatusByPaneKey.get(write.subjectKey)?.userAttention
  ) {
    // No journal read: the chat's own banner still follows its toggle.
    state.acknowledgeAgents([write.subjectKey], [])
  }
}
