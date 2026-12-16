import {
  AGENT_SESSION_ATTENTION_ACK_INTENT_RUNTIME_CAPABILITY,
  AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/view/agent-session-attention-capabilities'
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
import {
  structuredAgentSessionHostCapabilityState,
  structuredAgentSessionHostSupports
} from '../host-capabilities/structured-agent-session-host-support'

/** The user read this chat: the owning host withdraws the phone alerts it pushed for it. An older
 *  host has no such method and is skipped; a failure is bookkeeping and only logged. */
export async function acknowledgeStructuredAgentSessionAttention(
  target: RuntimeClientTarget,
  sessionId: string,
  observedCursor: AgentJournalCursor,
  intent?: 'explicit'
): Promise<boolean> {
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
    const params = { sessionId, observedCursor: capturedCursor }
    const intentSupport = intent
      ? await structuredAgentSessionHostCapabilityState(
          target,
          AGENT_SESSION_ATTENTION_ACK_INTENT_RUNTIME_CAPABILITY
        )
      : 'unsupported'
    if (intentSupport !== 'unsupported') {
      try {
        return (
          await callRuntimeRpc<{ acknowledged: boolean }>(
            target,
            'agentSession.acknowledgeAttention',
            { ...params, intent }
          )
        ).acknowledged
      } catch (error) {
        // A host that refuses `intent` (unproven or rolled back) still withdraws its phone alerts.
        console.warn('[structured-session-attention] acknowledgement intent refused', error)
      }
    }
    const result = await callRuntimeRpc<{ acknowledged: boolean }>(
      target,
      'agentSession.acknowledgeAttention',
      params
    )
    // Other desktops saw a view, so an explicit read the host may yet relay stays retryable.
    return result.acknowledged && (intent === undefined || intentSupport === 'unsupported')
  } catch (error) {
    console.warn('[structured-session-attention] acknowledgement failed', error)
    return false
  }
}
