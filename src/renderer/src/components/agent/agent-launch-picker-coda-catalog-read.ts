import { mergeDiscoveredCatalogModels } from '../../../../shared/native-chat/input/session-options/native-chat-discovered-catalog-models'
import { getAgentSessionOptionCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import { agentPickerModelFromCatalogModel } from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'

/**
 * Coda has no models subcommand; its catalog lives at ~/.coda/catalog/<hash>.json. The
 * sandboxed renderer has no fs bridge for that path, so the read goes through the main
 * process, which owns the local coda home.
 */
export async function readRendererCodaModelCatalog(): Promise<AgentSessionModelCatalogResult> {
  const models = await window.api.coda.readModelCatalog()
  const catalog = getAgentSessionOptionCatalog('coda')
  if (!models || !catalog) {
    return { origin: 'unknown' }
  }
  return {
    origin: 'probe',
    fetchedAt: Date.now(),
    models: mergeDiscoveredCatalogModels(
      'coda',
      catalog,
      models.map((model) => ({ ...model, options: [] }))
    ).map(agentPickerModelFromCatalogModel)
  }
}
