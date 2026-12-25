import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { structuredAgentSessionTargetForHost } from '../session-ownership/structured-agent-session-owner'
import { callStructuredAgentSession } from './structured-agent-session-call'

/** Takes a closed chat off its host's sidebar list; the host's status feed drops the row. */
export async function removeClosedStructuredAgentSession(
  hostId: ExecutionHostId,
  sessionId: string
): Promise<void> {
  const target = structuredAgentSessionTargetForHost(hostId)
  if (!target) {
    throw new Error('No runtime serves this host')
  }
  await callStructuredAgentSession(target, 'agentSession.removeClosedFromList', { sessionId })
}
