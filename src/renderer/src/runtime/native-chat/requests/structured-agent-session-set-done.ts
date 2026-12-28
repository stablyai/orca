import { AGENT_SESSION_SET_DONE_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { isRuntimeScopeForbiddenError } from '../../rpc/calls/runtime-rpc-result'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { structuredAgentSessionTargetForHost } from '../session-ownership/structured-agent-session-owner'
import { callStructuredAgentSession } from './structured-agent-session-call'

/** Whether the chat is Done on its host afterwards. False too where the host keeps no such mark: an
 *  older one, a teammate's, or for a chat it never lists. */
export async function setStructuredAgentSessionDone(
  hostId: ExecutionHostId,
  sessionId: string,
  done: boolean
): Promise<boolean> {
  const target = structuredAgentSessionTargetForHost(hostId)
  if (
    !target ||
    (target.kind === 'environment' &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        AGENT_SESSION_SET_DONE_RUNTIME_CAPABILITY
      )))
  ) {
    return false
  }
  try {
    const result = await callStructuredAgentSession<{ done: boolean }>(
      target,
      'agentSession.setDone',
      { sessionId, done }
    )
    return result.done
  } catch (error) {
    if (isRuntimeScopeForbiddenError(error)) {
      return false
    }
    throw error
  }
}
