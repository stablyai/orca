import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  isCustomAcpAgentId,
  type CustomAcpAgentId
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import { hasExplicitTuiLaunchCommand } from '../../../shared/agent-launch/startup/tui-agent-launch-command-override'

/** A built-in agent, or one the host's settings define. */
export type AcpAgentId = TuiAgent | CustomAcpAgentId

export function isBuiltinAcpAgent(agent: AcpAgentId): agent is TuiAgent {
  return !isCustomAcpAgentId(agent)
}

// Custom ACP agents have no Command setting to override their launch.
export const hasBuiltinCommandSetting = (
  settings: Parameters<typeof hasExplicitTuiLaunchCommand>[0],
  agent: AcpAgentId
): boolean => isBuiltinAcpAgent(agent) && hasExplicitTuiLaunchCommand(settings, agent)
