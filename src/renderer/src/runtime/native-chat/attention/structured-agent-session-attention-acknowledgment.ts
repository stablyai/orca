import { AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/view/agent-session-attention-capabilities'
import '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import '../../../../../shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import '../../rpc/compatibility/runtime-capability-proof'
import '../../hosts/capabilities/local-runtime-capabilities'
import '../../rpc/subscriptions/runtime-rpc-subscribe'
import '../requests/structured-agent-session-request-timeouts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAttentionAcknowledgement } from '../../../../../shared/agent-session/view/agent-session-attention'
import { structuredAgentSessionHostCapabilityState } from '../host-capabilities/structured-agent-session-host-support'

/** The user read this chat: the owning host withdraws the phone alerts it pushed for it. An older
 *  host has no such method and is skipped; a failure is bookkeeping and only logged. */
export async function acknowledgeStructuredAgentSessionAttention(
  target: RuntimeClientTarget,
  sessionId: string,
  observedCursor: AgentJournalCursor,
  observedCodexTurnId?: string
): Promise<StructuredAttentionAcknowledgement> {
  const capturedCursor = { ...observedCursor }
  try {
    const capability = await structuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY
    )
    if (capability !== 'supported') {
      return { acknowledged: false, providerTurn: capability === 'unknown' ? 'retry' : 'skipped' }
    }
    return await callRuntimeRpc<StructuredAttentionAcknowledgement>(
      target,
      'agentSession.acknowledgeAttention',
      {
        sessionId,
        observedCursor: capturedCursor,
        // A local renderer and its host share this build; older paired hosts do not know this field.
        ...(target.kind === 'local' && observedCodexTurnId ? { observedCodexTurnId } : {})
      }
    )
  } catch (error) {
    console.warn('[structured-session-attention] acknowledgement failed', error)
    return { acknowledged: false, providerTurn: 'retry' }
  }
}
