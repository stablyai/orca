import type { AppState } from '../types'

/** An opened but unsent chat already has a status row, so only a prompt proves an agent started. */
export function selectHasPromptedAgent(
  s: Pick<AppState, 'agentStatusByPaneKey' | 'settings'>
): boolean {
  if (s.settings?.telemetry?.protectedMilestones?.firstAgentInteractionDay !== undefined) {
    return true
  }
  for (const entry of s.agentStatusByPaneKey.values()) {
    if (entry.prompt) {
      return true
    }
  }
  return false
}
