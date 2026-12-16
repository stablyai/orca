import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  isCustomAcpAgentId,
  type CustomAcpAgentId
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent'

/** A built-in agent, or one the host's settings define. */
export type AcpAgentId = TuiAgent | CustomAcpAgentId

export function isBuiltinAcpAgent(agent: AcpAgentId): agent is TuiAgent {
  return !isCustomAcpAgentId(agent)
}
