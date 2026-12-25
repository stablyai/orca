import { agentLaunchPreferenceOptions } from '../../../../shared/agent-launch/choices/agent-launch-preferences'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'

export function toAgentSessionOptions(
  preferences: AgentLaunchPreferences | undefined
): Record<string, string> | undefined {
  return agentLaunchPreferenceOptions(preferences)
}
