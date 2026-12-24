import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentFocusResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget,
  type RuntimeNavigationTarget
} from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { RpcContext } from '../rpc/core'
import { requireStructuredAgentAudience } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

type FocusRequest = {
  id: string
  messageId?: string
  navigation?: RuntimeNavigationTarget
}

/** Focuses a native chat session in Orca's desktop window and, when `messageId` is provided,
 *  scrolls to and highlights that message; missing messages degrade to focusing the session. */
export async function focusAgentConversation(
  ctx: RpcContext,
  request: FocusRequest
): Promise<AgentFocusResult> {
  const resolved = await resolveAgentConversation(ctx.runtime, request.id)
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent. Focus it with \`orca terminal switch\` using its terminal handle from \`orca agent show\`.`
    )
  }
  const { record, store, orcaSessionId } = resolved
  requireStructuredAgentAudience(ctx, record.provider)
  const running = resolveLineageRunningSession(store, record.sessionId)
  if (running.kind === 'other-host') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} runs on another host. Focus it there, or add \`--environment <host>\`.`
    )
  }
  if (running.kind === 'unverifiable') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't verify agent ${orcaSessionId}'s current conversation after /clear. Open the agent in Orca and try again.`
    )
  }
  const { sessionId } = running
  const worktreeId = running.record.location.workspaceId
  const navigateHost = navigationTargetsHost(
    resolveRuntimeNavigationTarget({ navigation: request.navigation, clientKind: ctx.clientKind })
  )
  if (!navigateHost) {
    return {
      orcaSessionId,
      sessionId,
      worktreeId,
      focused: false,
      scrolledToMessage: false
    }
  }
  const result = await ctx.runtime.focusAgentChat({
    worktreeId,
    sessionId,
    tabId: structuredAgentSessionTabId(sessionId),
    ...(request.messageId ? { messageId: request.messageId } : {})
  })
  return {
    orcaSessionId,
    sessionId,
    worktreeId,
    focused: result.focused,
    scrolledToMessage: result.focused && result.scrolledToMessage
  }
}
