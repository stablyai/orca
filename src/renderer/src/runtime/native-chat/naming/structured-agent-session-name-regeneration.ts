import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

type RegenerateNameOutcome = 'accepted' | 'refused' | 'error'

/** Asks the owning host to name the chat again, distinguishing explicit refusal from transport error. */
export async function regenerateStructuredAgentSessionNameOutcome(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<RegenerateNameOutcome> {
  try {
    const result = await callRuntimeRpc(target, 'agentSession.regenerateName', { sessionId })
    return result.accepted ? 'accepted' : 'refused'
  } catch (error) {
    console.warn('[structured-session-naming] regenerate failed', error)
    return 'error'
  }
}

/** Asks the owning host to name the chat again; the status feed carries the outcome. */
export async function regenerateStructuredAgentSessionName(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<boolean> {
  return (await regenerateStructuredAgentSessionNameOutcome(target, sessionId)) === 'accepted'
}
