import { AgentSessionAcquisitionExitUnprovenError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import type { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'
import type { AcpSharedServerPool } from '../../shared-server/acp-shared-server-pool'
import { startAcpStructuredSession } from './acp-structured-start'
import { acpAcquireFailure } from './acp-startup-outcome'

export async function startAcpAttempt(
  deps: AcpStructuredSessionAdapterDeps,
  children: AcpStructuredChildren,
  input: StructuredAgentSessionAcquireInput,
  now: () => number,
  graceMs: () => number,
  sharedServers?: AcpSharedServerPool
) {
  const sessionId = input.identity.sessionId
  const gate = deps.spec.launchGate?.enter(input.signal)
  const attempt = children.starts.begin(gate?.signal ?? input.signal)
  try {
    if (!(await children.stop(sessionId))) {
      throw new AgentSessionAcquisitionExitUnprovenError(
        new Error(`the previous ${deps.spec.agent} child for ${sessionId} could not be stopped`)
      )
    }
    return await startAcpStructuredSession(
      deps,
      children,
      { ...input, signal: attempt.signal },
      attempt,
      now,
      graceMs,
      sharedServers
    )
  } catch (error) {
    throw acpAcquireFailure(error)
  } finally {
    children.starts.end(attempt)
    gate?.leave()
  }
}
