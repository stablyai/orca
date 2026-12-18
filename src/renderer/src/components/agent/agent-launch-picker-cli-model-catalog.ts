import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import { getAgentSessionOptionCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import { optionCatalogAgent } from '../../../../shared/agent-session/options/option-catalog-agent'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerModelFromCatalogModel } from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import {
  catalogModelsFromModelDiscovery,
  mergeDiscoveredCatalogModels
} from '../../../../shared/native-chat/input/session-options/native-chat-discovered-catalog-models'
import { isNativeChatAgent } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { discoverRuntimeCommitMessageModels } from '@/runtime/source-control/git/runtime-git-model-discovery'
import { readCodaModelCatalog } from '../../../../shared/agent-session/options/model-catalog/coda-model-catalog-reader'

/** Agents with no structured chat (Agent Teams counts as Claude) list models through their CLI.
 *  Coda is a native-chat agent but has no models subcommand: its catalog is read from disk. */
export function agentPickerListsCliModels(entry: Pick<AgentPickerEntry, 'agent'>): boolean {
  return (
    (entry.agent === 'coda' || !isNativeChatAgent(optionCatalogAgent(entry.agent))) &&
    getAgentSessionOptionCatalog(entry.agent)?.listModels !== undefined
  )
}

export async function readAgentPickerCliModelCatalog(
  agent: AgentPickerEntry['agent'],
  runtime: RuntimeGitContext
): Promise<AgentSessionModelCatalogResult> {
  const catalog = getAgentSessionOptionCatalog(agent)
  if (!catalog) {
    return { origin: 'unknown' }
  }
  // Coda has no models subcommand; its catalog lives on disk, so read it instead of spawning a CLI.
  if (agent === 'coda') {
    const models = await readCodaModelCatalog()
    return models
      ? {
          origin: 'probe',
          fetchedAt: Date.now(),
          models: mergeDiscoveredCatalogModels(
            agent,
            catalog,
            models.map((model) => ({ ...model, options: [] }))
          ).map(agentPickerModelFromCatalogModel)
        }
      : { origin: 'unknown' }
  }
  const result = await discoverRuntimeCommitMessageModels(runtime, agent)
  // Only a real listing may replace the seed: the picker retires saved picks missing from it.
  const discovered =
    result.success && result.catalogOrigin === 'probe'
      ? catalogModelsFromModelDiscovery(agent, result)
      : null
  return discovered
    ? {
        origin: 'probe',
        fetchedAt: Date.now(),
        models: mergeDiscoveredCatalogModels(agent, catalog, discovered).map(
          agentPickerModelFromCatalogModel
        )
      }
    : { origin: 'unknown' }
}
