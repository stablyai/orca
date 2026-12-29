import { notifiesWithSlackMentions } from '../../../../../../shared/connectors/slack-message-markup'
import type { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { readBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readBotOwnChats } from '@/lib/bot-own-work'
import { ownBotHost } from '@/lib/bot-hosts'
import {
  botGroupRoomMembers,
  findBotGroupRoomOfSession,
  isBotGroupMemberSession
} from '../../../../../../shared/bots/groups/bot-group'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import type { AgentSessionAttentionEdge } from '../../../../../../shared/agent-session/view/agent-session-attention'
import { readBotBackgroundSessionTabs } from '../../../bots/chats/bot-background-sessions'
import { isBotBackgroundChatNews } from '../../../bots/chats/bot-background-chat-news'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'

/** Whether the session answers a thread in Slack, or one whose tags are written the same, per the links its folder workspace keeps. */
export function isSlackThreadSession(
  state: ReturnType<typeof useAppStore.getState>,
  workspaceId: string,
  sessionId: string
): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  const folderId = scope?.type === 'folder' ? scope.folderWorkspaceId : null
  return (
    folderId !== null &&
    (selectFolderWorkspaces(state) ?? []).some(
      (workspace) =>
        workspace.id === folderId &&
        workspace.externalConversations?.some(
          (link) => link.sessionId === sessionId && notifiesWithSlackMentions(link.source)
        )
    )
  )
}

/** A turn in the tabless session of the bot whose home this is: see isBotBackgroundChatNews. */
export function isTablessBotChatNews(
  bots: ReturnType<typeof readBots>,
  tab: StructuredTab,
  edge: AgentSessionAttentionEdge
): boolean {
  // Stand-ins are this app's own host's sessions, so only its bot owns one; a paired server's bot
  // can share the folder id.
  const { hostId } = ownBotHost()
  const bot = bots.find(
    (candidate) =>
      candidate.hostId === hostId &&
      folderWorkspaceKey(candidate.folderWorkspaceId) === tab.worktreeId
  )
  return (
    bot !== undefined &&
    isBotBackgroundChatNews({
      edge,
      tab,
      standIns: readBotBackgroundSessionTabs(),
      homeChatSessionId: bot.chatSessionId,
      ownChatPaneKeys: readBotOwnChats(bot)?.map((chat) => chat.paneKey)
    })
  )
}

/** A group member's news is still its bot's: that bot's switches silence it, though it reads in the room. */
export function botHomeOfSession(sessionId: string): string | null {
  const room = isBotGroupMemberSession(sessionId)
    ? findBotGroupRoomOfSession(readBotGroups(), sessionId)
    : null
  const botId = room
    ? botGroupRoomMembers(room.group)
        .flat()
        .find((member) => member.sessionId === sessionId)?.botId
    : undefined
  const bot = botId ? readBots().find((candidate) => candidate.id === botId) : undefined
  return bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
}
