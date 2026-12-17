import { withAgentModelRouteModels } from '../../../shared/agent-launch/model-routes/agent-model-routes'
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
