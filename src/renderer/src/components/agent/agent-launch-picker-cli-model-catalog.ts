import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import {
  getAgentSessionOptionCatalog,
  getAgentSessionOptionLaunchCatalog
} from '../../../../shared/agent-session/options/agent-session-option-catalog'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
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

/** Agents with no structured chat (Agent Teams counts as Claude) list models through their CLI. */
export function agentPickerListsCliModels(entry: Pick<AgentPickerEntry, 'agent'>): boolean {
  return (
    !isNativeChatAgent(optionCatalogAgent(entry.agent)) &&
    getAgentSessionOptionCatalog(entry.agent)?.listModels !== undefined
  )
}

/** Agents with no model listing whose model IDs only pass through a terminal launch flag (Freehand). */
export function agentPickerModelIsFlagOnly(agent: TuiAgent): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(optionCatalogAgent(agent))
  return (
    !isNativeChatAgent(optionCatalogAgent(agent)) &&
    !agentPickerListsCliModels({ agent }) &&
    Boolean(catalog?.modelApply.launchArgs) &&
    (catalog?.models.length ?? 0) === 0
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
