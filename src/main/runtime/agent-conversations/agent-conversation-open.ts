import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentOpenResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import type { RpcContext } from '../rpc/core'
import { agentLaunchMovesHostWindow } from '../rpc/methods/agent-launch/agent-launch-tab-publication'
import { requireStructuredAgentAudience } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { revealAgentSessionTab } from '../rpc/methods/structured-sessions/conversation/structured-agent-session-reveal'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

type OpenRequest = { id: string; focus?: boolean }

/** `orca agent open`: gives a closed chat its tab back, as Session History does. It reveals the
 *  record and publishes its tab, so no agent is started, woken or sent anything. */
export async function openAgentConversation(
  ctx: RpcContext,
  request: OpenRequest
): Promise<AgentOpenResult> {
  const resolved = await resolveAgentConversation(ctx.runtime, request.id)
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent, which this command does not reopen. Bring its pane back with \`orca terminal switch --terminal <handle>\` (orca agent show lists the handle), or reopen it in Orca. Nothing was opened.`
    )
  }
  const { record, store, orcaSessionId } = resolved
  requireStructuredAgentAudience(ctx, record.provider)
  const running = resolveLineageRunningSession(store, record.sessionId)
  if (running.kind === 'other-host') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} runs on another host. Open it there, or add \`--environment <host>\`. Nothing was opened.`
    )
  }
  if (running.kind === 'unverifiable') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't verify agent ${orcaSessionId}'s current conversation after /clear. Open the agent in Orca and try again. Nothing was opened.`
    )
  }
  const { sessionId } = running
  // A bot's chats open through the bot's own command, which lists and names them by its own ids.
  if (
    isBotGroupMemberSession(sessionId) ||
    botOfHomeWorkspace(ctx.runtime.bots.list(), record.location.workspaceId)
  ) {
    throw new AgentConversationRefusal(
      CODES.botChat,
      `Agent ${orcaSessionId} is one of a bot's own chats, which \`orca bot chats open\` opens in that bot's home. Nothing was opened.`
    )
  }
  // A paired caller selects its own view; only a caller that moves this host's window focuses it.
  const focus = request.focus === true && agentLaunchMovesHostWindow(ctx)
  const reply = await revealAgentSessionTab({ sessionId, activate: focus }, ctx)
  if (!reply.ok) {
    throw new AgentConversationRefusal(
      CODES.openRefused,
      `${reply.refusal.message} Nothing was opened.`
    )
  }
  if (focus) {
    ctx.runtime.focusLaunchedChatInHostWindow(reply.workspaceId, reply.sessionId)
  }
  return {
    orcaSessionId,
    sessionId: reply.sessionId,
    workspaceId: reply.workspaceId,
    agent: reply.agent,
    focused: focus
  }
}
