import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AGENT_SESSION_SUBAGENT_ASSIGNMENT_CAPABILITY,
  type AgentSessionSubagentAssignment,
  type AgentSessionSubagentAssignmentRead
} from '../../../../../shared/agent-session/subagents/agent-session-subagent-assignment'
import { structuredAgentSessionHostSupports } from '../host-capabilities/structured-agent-session-host-support'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

export async function readStructuredSubagentAssignment(
  target: RuntimeClientTarget,
  request: AgentSessionSubagentAssignmentRead
): Promise<string | null> {
  if (
    !(await structuredAgentSessionHostSupports(
      target,
      AGENT_SESSION_SUBAGENT_ASSIGNMENT_CAPABILITY
    ))
  ) {
    return null
  }
  const result = await callRuntimeRpc<AgentSessionSubagentAssignment>(
    target,
    'agentSession.subagentAssignment',
    request
  )
  return result.prompt
}
