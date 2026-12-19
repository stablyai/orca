import { withAgentModelRouteModels } from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  agentModelRouteLiveSync,
  agentModelRouteSettings
} from '../../agent-launch/model-routes/agent-model-route-store'
import type { AgentModelCatalogService } from './agent-model-catalog-service-contract'

type Result = Parameters<typeof withAgentModelRouteModels>[2]

/** Every answer lists the agent's live routed models beside its own listing. */
export function withRoutedModelsInCatalog(
  service: AgentModelCatalogService
): AgentModelCatalogService {
  const add = async (agent: string, result: Result, preserveUnknown: boolean) => {
    const sync = agentModelRouteLiveSync()
    return sync
      ? withAgentModelRouteModels(
          agentModelRouteSettings(),
          agent,
          result,
          await sync.liveModels(),
          preserveUnknown ? { preserveUnknown: true } : undefined
        )
      : result
  }
  return {
    ...service,
    snapshot: (params) => {
      const sync = agentModelRouteLiveSync()
      const result = service.snapshot(params)
      return sync
        ? withAgentModelRouteModels(
            agentModelRouteSettings(),
            params.agent,
            result,
            sync.lastLiveModels(),
            { preserveUnknown: true }
          )
        : result
    },
    prepareSaved: async (params) => add(params.agent, await service.prepareSaved(params), true),
    read: async (params) =>
      add(
        params.agent,
        await service.read(params),
        params.savedOnly === true || params.verifiedOnly === true || params.waitForListing !== true
      ),
    demandAndRead: async (params) =>
      add(
        params.agent,
        await service.demandAndRead(params),
        params.savedOnly === true || params.verifiedOnly === true
      )
  }
}

/** Merges live routed models into a live session's options without duplicating or dropping unverified rows. */
export async function mergeLiveRoutedModels<
  T extends { models: AgentSessionModelOption[]; listedModelIds?: string[] }
>(agent: string, options: T): Promise<T> {
  const sync = independentAgentModelCatalog(agent) ? null : agentModelRouteLiveSync()
  if (!sync) {
    return options
  }
  const merged = withAgentModelRouteModels(
    agentModelRouteSettings(),
    agent,
    { origin: 'live-session', models: options.models, fetchedAt: Date.now() },
    await sync.liveModels()
  )
  if (merged.origin === 'unknown' || merged.models === options.models) {
    return options
  }
  const beforeIds = new Set(options.models.map((row) => row.id))
  const afterIds = new Set(merged.models.map((row) => row.id))
  const addedRouteIds = merged.models.filter((row) => !beforeIds.has(row.id)).map((row) => row.id)
  return {
    ...options,
    models: merged.models,
    ...(options.listedModelIds
      ? {
          listedModelIds: [
            ...new Set([
              ...options.listedModelIds.filter((id) => afterIds.has(id)),
              ...addedRouteIds
            ])
          ]
        }
      : {})
  }
}
