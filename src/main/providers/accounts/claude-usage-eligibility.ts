import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type ClaudeUsageSettings = {
  disabledTuiAgents: GlobalSettings['disabledTuiAgents']
  claudeManagedAccounts: readonly unknown[]
}

export function isClaudeUsageEnabled(
  settings: ClaudeUsageSettings,
  usageSurfaceShown: boolean
): boolean {
  return (
    isTuiAgentEnabled('claude', settings.disabledTuiAgents) ||
    isTuiAgentEnabled('claude-agent-teams', settings.disabledTuiAgents) ||
    (usageSurfaceShown && settings.claudeManagedAccounts.length > 0)
  )
}
