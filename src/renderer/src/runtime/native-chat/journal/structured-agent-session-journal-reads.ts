import { AGENT_SESSION_CONVERSATION_OUTLINE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentSessionConversationOutline } from '../../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import { structuredAgentSessionHostSupports } from '../host-capabilities/structured-agent-session-host-support'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'

/** Null when the host predates the outline, without calling it. A failed read
 *  rejects, so the caller can retry it; the rail maps loaded messages meanwhile. */
export async function readStructuredAgentSessionConversationOutline(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<AgentSessionConversationOutline | null> {
  if (
    !(await structuredAgentSessionHostSupports(
      target,
      AGENT_SESSION_CONVERSATION_OUTLINE_RUNTIME_CAPABILITY
    ))
  ) {
    return null
  }
  return callRuntimeRpc(target, 'agentSession.conversationOutline', { sessionId })
}

/** One item whole, as the host keeps it; null when the host no longer has it. Call only after
 *  `supportsStructuredAgentSessionItemDetail`; a failed read rejects. */
export async function readStructuredAgentSessionItem(
  target: RuntimeClientTarget,
  sessionId: string,
  itemId: string
): Promise<AgentJournalRenderItem | null> {
  const result = await callRuntimeRpc(target, 'agentSession.item', {
    sessionId,
    itemId
  })
  return result?.item ?? null
}

export type FailureLaunchedAccount = { accountId: string | null; pinnedAccountId: string | null }

/** The saved account a not-signed-in failure on this computer ran on, null when it isn't known, and
 *  the account the chat is pinned to now, null when it follows the selection. */
export async function readLocalFailureLaunchedAccount(
  sessionId: string,
  itemId: string
): Promise<FailureLaunchedAccount> {
  const result = await callRuntimeRpc({ kind: 'local' }, 'agentSession.item', { sessionId, itemId })
  return {
    accountId: result?.launchedAccountId ?? null,
    pinnedAccountId: result?.pinnedAccountId ?? null
  }
}
