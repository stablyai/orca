import type { ReadableAgentAttentionUnread } from '@/attention/agent-attention-contract'
import { terminalTabHasUnreadActivity } from '@/components/tab-bar/terminal-tabs/terminal-tab-activity-status'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { BotGroup } from '../../../shared/bots/bot-group-schema'
import { botGroupRoomMembersOf } from '../../../shared/bots/bot-group-status'
import { botGroupRoomSessions } from './bot-group-room-sessions'

export type BotGroupRoomUnreadState = {
  unreadTerminalTabs: Record<string, ReadableAgentAttentionUnread>
  unreadAgentCompletionPanes: Record<string, ReadableAgentAttentionUnread>
}

/** Whether a bot-group room (Main or a thread) has unread activity on any of its member sessions. */
export function botGroupRoomUnread(
  roomId: string,
  state: BotGroupRoomUnreadState,
  group?: Pick<BotGroup, 'id' | 'members' | 'threads'>
): boolean {
  const sessionTabIds = group
    ? botGroupRoomMembersOf(group, roomId).map(({ sessionId }) =>
        structuredAgentSessionTabId(sessionId)
      )
    : botGroupRoomSessions(roomId).map((session) => session.id)
  return sessionTabIds.some((terminalTabId) =>
    terminalTabHasUnreadActivity({
      terminalTabId,
      unreadTerminalTabs: state.unreadTerminalTabs,
      unreadAgentCompletionPanes: state.unreadAgentCompletionPanes
    })
  )
}
