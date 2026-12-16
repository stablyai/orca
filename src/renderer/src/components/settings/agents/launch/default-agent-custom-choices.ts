import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { buildDefaultAgentSettingsUpdate } from '../../../../../../shared/agent-launch/choices/default-agent-settings'
import {
  normalizeCustomAcpAgents,
  savedCustomAcpDefaultAgent
} from '../../../../../../shared/agent-launch/custom-acp/custom-acp-agent'
import type { DefaultAgentCustomChoices } from './DefaultAgentSetting'

/** The Default agent choices for this computer's custom ACP agents; none while there are none. */
export function defaultAgentCustomChoices(local: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): DefaultAgentCustomChoices | undefined {
  const agents = normalizeCustomAcpAgents(local.settings.customAcpAgents)
    .filter((agent) => !agent.disabled)
    .map(({ id, name }) => ({ id, name }))
  if (agents.length === 0) {
    return undefined
  }
  return {
    agents,
    selected: savedCustomAcpDefaultAgent(local.settings)?.id ?? null,
    // Clears the built-in default, so one agent is the default.
    onSelect: (agent) => {
      void Promise.resolve(
        local.updateSettings({
          ...buildDefaultAgentSettingsUpdate(null),
          defaultCustomAcpAgent: agent
        })
      ).catch((error: unknown) => console.error('Failed to set the default agent:', error))
    }
  }
}
