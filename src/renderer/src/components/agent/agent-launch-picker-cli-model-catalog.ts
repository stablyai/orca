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

/** Agents without a structured chat target (or SSH-only Doubao) list models through their CLI. */
export function agentPickerListsCliModels(
  entry: Pick<AgentPickerEntry, 'agent'>,
  connectionId?: string
): boolean {
  return (
    ((!connectionId && !isNativeChatAgent(optionCatalogAgent(entry.agent))) ||
      (Boolean(connectionId) && entry.agent === 'doubao')) &&
    getAgentSessionOptionCatalog(entry.agent)?.listModels !== undefined
  )
}

export async function readAgentPickerCliModelCatalog(
  agent: AgentPickerEntry['agent'],
  runtime: RuntimeGitContext,
  signal?: AbortSignal
): Promise<AgentSessionModelCatalogResult> {
  const catalog = getAgentSessionOptionCatalog(agent)
  if (!catalog) {
    return { origin: 'unknown' }
  }
  const result = await discoverRuntimeCommitMessageModels(runtime, agent, signal)
  if (agent === 'doubao') {
    if (!result.success) {
      if (result.unavailable) {
        return { origin: 'unknown', unavailable: result.unavailable }
      }
      throw Object.assign(new Error(result.error), { code: result.code })
    }
    if (result.catalogOrigin === 'probe' && !result.models.length) {
      return { origin: 'probe', models: [], fetchedAt: Date.now() }
    }
  }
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
