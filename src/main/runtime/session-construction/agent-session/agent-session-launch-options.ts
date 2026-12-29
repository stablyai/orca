import { AUTO_COMPACT_WINDOW_OPTION_ID } from '#shared/agent-session/options/auto-compact-window'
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
    ...(preferences.mode ? { mode: preferences.mode } : {}),
    ...(preferences.autoCompactWindow
      ? { [AUTO_COMPACT_WINDOW_OPTION_ID]: preferences.autoCompactWindow }
      : {})
  }
  return Object.keys(options).length > 0 ? options : undefined
}
