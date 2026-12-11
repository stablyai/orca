import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentOpenResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { RpcContext } from '../rpc/core'
import { revealStructuredAgentSession } from '../rpc/methods/structured-sessions/conversation/structured-agent-session-reveal'
import { agentConversationStatuses } from './agent-conversation-list'
import {
  resolveAgentConversation,
  type ResolvedAgentConversation
} from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'
import { requireChatRunningHere } from './agent-conversation-running-chat'

/** `orca agent open`: a chat gets its tab back, as Reveal in the app does, and a terminal agent's pane
 *  is brought forward, as `orca terminal focus` does. `focus` is true only when this caller may move the
 *  host window; without it nothing is selected. Opening never starts an agent or answers a prompt. */
export async function openAgentConversation(
  ctx: RpcContext,
  request: { id: string; focus: boolean }
): Promise<AgentOpenResult> {
  const resolved = await resolveAgentConversation(ctx.runtime, request.id)
  return resolved.kind === 'chat'
    ? openChat(ctx, resolved, request.focus)
    : openTerminalAgent(ctx, resolved, request.focus)
}

async function openChat(
  ctx: RpcContext,
  resolved: Extract<ResolvedAgentConversation, { kind: 'chat' }>,
  focus: boolean
): Promise<AgentOpenResult> {
  const { orcaSessionId } = resolved
  const running = requireChatRunningHere(resolved, 'open')
  const revealed = await revealStructuredAgentSession({ sessionId: running.sessionId }, ctx, focus)
  if (!revealed.ok) {
    throw new AgentConversationRefusal(CODES.unavailable, revealed.refusal.message)
  }
  // Moving the window is an effect on the user's screen, so a plugin that lost approval while the
  // reveal ran must not do it.
  ctx.plugin?.assertActive?.()
  const focused =
    focus && ctx.runtime.focusLaunchedChatInHostWindow(revealed.workspaceId, revealed.sessionId)
  return {
    orcaSessionId,
    kind: 'chat',
    sessionId: revealed.sessionId,
    workspaceId: revealed.workspaceId,
    title: running.record.conversationName ?? null,
    focused
  }
}

async function openTerminalAgent(
  ctx: RpcContext,
  resolved: Extract<ResolvedAgentConversation, { kind: 'terminal' }>,
  focus: boolean
): Promise<AgentOpenResult> {
  const place = (await agentConversationStatuses(resolved)).find((status) => status.terminalHandle)
  if (!place?.terminalHandle) {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent with no open terminal to bring forward. If it is asleep, reopen its workspace in Orca first.`
    )
  }
  // The status read above awaits, and the focus waits behind any reveal already running, so the check
  // runs where the window is asked to move: a plugin that lost approval meanwhile must not do it.
  const focused = await ctx.runtime.focusTerminal(place.terminalHandle, {
    navigateHost: focus,
    beforeNavigate: () => ctx.plugin?.assertActive?.()
  })
  return {
    orcaSessionId: resolved.orcaSessionId,
    kind: 'terminal',
    workspaceId: focused.worktreeId,
    title: null,
    focused: focused.navigated === true
  }
}
