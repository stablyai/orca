import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentOpenResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import type { RpcContext } from '../rpc/core'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { agentLaunchCallerNavigationId } from '../rpc/methods/agent-launch/agent-launch-caller-selection'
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
      `Agent ${resolved.orcaSessionId} is a terminal agent, which this command does not reopen. \`orca terminal switch --terminal <handle>\` brings its pane back only while that terminal's PTY is still connected (orca agent show lists the handle); once it has exited, switch fails with \`terminal_exited\` and only Orca can reopen it. Nothing was opened.`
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
  // A paired caller moves only its own view, as a paired launch does; this host's window stays put.
  const movesHostWindow = agentLaunchMovesHostWindow(ctx)
  const focus = request.focus === true
  // Every open is explicit: a client that still hides this row must show it again, focus or not.
  const reply = await revealAgentSessionTab(
    { sessionId, activate: focus && movesHostWindow, republish: true },
    ctx
  )
  if (!reply.ok) {
    if ('effectsApplied' in reply.refusal && reply.refusal.effectsApplied === true) {
      // The tab's visibility write is durable and is not rolled back, so this is unknown, not effect-free.
      throw new OrchestrationError(
        'operation_unknown',
        `Opening chat ${orcaSessionId} may already have taken effect: Orca recorded its tab as open but could not finish showing it. Check it with \`orca agent show\` before retrying.`
      )
    }
    throw new AgentConversationRefusal(
      CODES.openRefused,
      `${reply.refusal.message} Nothing was opened.`
    )
  }
  const focused = focus
    ? movesHostWindow
      ? ctx.runtime.focusLaunchedChatInHostWindow(reply.workspaceId, reply.sessionId)
      : await selectTabForCaller(ctx, reply.workspaceId, reply.sessionId)
    : false
  return {
    orcaSessionId,
    sessionId: reply.sessionId,
    workspaceId: reply.workspaceId,
    agent: reply.agent,
    focused
  }
}

/** The calling paired device's own view: reopen the row it may still hide, then select it there.
 *  `--focus` sends a follow intent to a live view of that device, moving it to the chat's workspace
 *  and tab; a host window is never asked to move. Bookkeeping, never a gate: the chat is open either
 *  way, so a view with no live subscriber returns false. */
async function selectTabForCaller(
  ctx: RpcContext,
  workspaceId: string,
  sessionId: string
): Promise<boolean> {
  const clientNavigationId = agentLaunchCallerNavigationId(ctx)
  if (clientNavigationId === null) {
    return false
  }
  try {
    await ctx.runtime.reopenMobileSessionTabForClient(workspaceId, sessionId, clientNavigationId)
    return await ctx.runtime.selectCreatedMobileSessionTabForClient(
      workspaceId,
      { sessionId },
      clientNavigationId,
      { follow: true }
    )
  } catch {
    return false
  }
}
