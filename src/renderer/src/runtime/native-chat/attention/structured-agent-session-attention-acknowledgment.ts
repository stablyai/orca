import { AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/view/agent-session-attention-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { structuredAgentSessionHostSupports } from '../host-capabilities/structured-agent-session-host-support'
import { sharedBotHostFor } from '../../hosts/shared-bot-hosts/shared-bot-host-catalog'

/** The user read this chat: the owning host withdraws the phone alerts it pushed for it. An older
 *  host has no such method and is skipped; a failure is bookkeeping and only logged. */
export async function acknowledgeStructuredAgentSessionAttention(
  target: RuntimeClientTarget,
  sessionId: string,
  observedCursor: AgentJournalCursor,
  only?: 'homeResult'
): Promise<boolean> {
  // Host read marks belong to the owner; a teammate's reads retire only their own desktop alerts.
  if (sharedBotHostFor(target) !== null) {
    return true
  }
  const capturedCursor = { ...observedCursor }
  try {
    if (
      !(await structuredAgentSessionHostSupports(
        target,
        AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY
      ))
    ) {
      return false
    }
    const result = await callRuntimeRpc(target, 'agentSession.acknowledgeAttention', {
      sessionId,
      observedCursor: capturedCursor,
      ...(only ? { homeResultOnly: true as const } : {})
    })
    return result.acknowledged
  } catch (error) {
    console.warn('[structured-session-attention] acknowledgement failed', error)
    return false
  }
}
