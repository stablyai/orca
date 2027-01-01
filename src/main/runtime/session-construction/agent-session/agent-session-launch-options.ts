import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'

export function toAgentSessionOptions(
  preferences: AgentLaunchPreferences | undefined
): Record<string, string> | undefined {
  if (!preferences) {
    return undefined
  }
  const options = {
    ...(preferences.model ? { model: preferences.model } : {}),
    ...(preferences.effort ? { effort: preferences.effort } : {}),
    ...(preferences.serviceTier ? { serviceTier: preferences.serviceTier } : {}),
    ...(preferences.mode ? { mode: preferences.mode } : {})
  }
  return Object.keys(options).length > 0 ? options : undefined
}
