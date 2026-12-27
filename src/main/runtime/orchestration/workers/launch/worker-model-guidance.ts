import { isNativeChatAgent } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { normalizeProviderSessionModel } from '../../../../../shared/agent-session/lifecycle/resume/provider-session-live-settings'
import { getAgentSessionOptionLaunchCatalog } from '../../../../../shared/agent-session/options/agent-session-option-catalog'
import type { AgentModelCatalogEntry } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'

/** A cached listing is a hint, not an allowlist. Only print intact IDs safe for a coordinator to copy. */
export function workerModelGuidance(
  agent: string,
  catalog: AgentModelCatalogEntry | null | undefined
): string | undefined {
  if (
    !isNativeChatAgent(agent) ||
    !getAgentSessionOptionLaunchCatalog(agent)?.supportsWorkerLaunchPreferences
  ) {
    return undefined
  }
  const command = `Run \`orca agent models --agent ${agent} --worktree <selector> --json\` with the worker's workspace on its host.`
  if (!catalog || catalog.agent !== agent || catalog.unavailable) {
    return command
  }
  const ids = catalog.models
    .slice(0, 6)
    .map((row) => row.id)
    .filter((id) => id.length <= 80 && normalizeProviderSessionModel(id) === id)
  if (!ids.length) {
    return command
  }
  const origin = catalog.origin === 'probe' ? 'provider probe' : 'live session'
  return `Orca's cached model IDs (last updated by a ${origin}) include ${ids.join(', ')}. ${command}`
}
