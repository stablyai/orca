import {
  agentSessionAttentionNews,
  type AgentSessionAttentionEdge
} from '../../../../../shared/agent-session/view/agent-session-attention'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/**
 * A bot's tabless thread or run (a Slack reply, an automation, Look around) that settled with
 * nothing waiting on the person: no tab can read it, so it must not light the bot's home. The
 * person's own chats with the bot, a group member's reply and anything waiting on them still do.
 */
export function isBotBackgroundChatNews({
  edge,
  tab,
  standIns,
  homeChatSessionId,
  ownChatPaneKeys
}: {
  edge: AgentSessionAttentionEdge
  tab: Tab
  /** The bot sessions with no tab, standing in for one. */
  standIns: readonly Tab[]
  homeChatSessionId: string | null | undefined
  /** The person's side chats with the bot; undefined while not known for sure, and then all count as theirs. */
  ownChatPaneKeys: readonly string[] | undefined
}): boolean {
  // A group member's reply reads in its room, so it keeps its unread.
  if (!standIns.includes(tab) || isBotGroupMemberSession(tab.entityId)) {
    return false
  }
  if (edge.type !== 'completion' || edge.completion.awaitingUser === true) {
    return false
  }
  if (agentSessionAttentionNews(edge)?.agentState !== 'done' || ownChatPaneKeys === undefined) {
    return false
  }
  const { sessionId } = edge.completion
  return sessionId !== homeChatSessionId && !ownChatPaneKeys.includes(chatPaneKey(sessionId))
}
