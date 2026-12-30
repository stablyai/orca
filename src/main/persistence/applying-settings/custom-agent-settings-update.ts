import { normalizeCustomAcpAgents } from '#shared/acp/custom-acp-agents'
import { normalizeCustomCliAgents } from '#shared/agent-launch/custom-cli-agents'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export function sanitizeCustomAgentSettingsUpdates(
  sanitizedUpdates: Partial<GlobalSettings>,
  updates: Partial<GlobalSettings>
): void {
  if ('customAcpAgents' in updates) {
    sanitizedUpdates.customAcpAgents = normalizeCustomAcpAgents(updates.customAcpAgents)
  }
  if ('customCliAgents' in updates) {
    sanitizedUpdates.customCliAgents = normalizeCustomCliAgents(updates.customCliAgents)
  }
}
