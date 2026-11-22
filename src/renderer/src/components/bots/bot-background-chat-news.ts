import {
  agentSessionAttentionNews,
  type AgentSessionAttentionEdge
} from '../../../../shared/agent-session/view/agent-session-attention'
import { structuredAgentSessionStatusPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-tab'

/**
 * A bot's tabless thread or run (a Slack reply, an automation, Look around) that settled with
 * nothing waiting on the person: no tab can read it, so it must not light the bot's home. The
 * person's own chats with the bot and anything waiting on them still do.
 */
export function isBotBackgroundChatNews({
  edge,
  standIn,
  homeChatSessionId,
  ownChatPaneKeys
}: {
  edge: AgentSessionAttentionEdge
  /** The session has no tab and stands in for one; group room members don't count. */
  standIn: boolean
  homeChatSessionId: string | null | undefined
  /** The person's side chats with the bot; undefined until its host says, and then all count as theirs. */
  ownChatPaneKeys: readonly string[] | undefined
}): boolean {
  if (!standIn || edge.type !== 'completion' || edge.completion.awaitingUser === true) {
    return false
  }
  if (agentSessionAttentionNews(edge)?.agentState !== 'done' || ownChatPaneKeys === undefined) {
    return false
  }
  const { sessionId } = edge.completion
  return (
    sessionId !== homeChatSessionId &&
    !ownChatPaneKeys.includes(structuredAgentSessionStatusPaneKey(sessionId))
  )
}
