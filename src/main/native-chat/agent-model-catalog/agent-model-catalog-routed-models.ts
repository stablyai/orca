import { withAgentModelRouteModels } from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  agentModelRouteLiveSync,
  agentModelRouteSettings
} from '../../agent-launch/model-routes/agent-model-route-store'
import type { AgentModelCatalogService } from './agent-model-catalog-service-contract'
import { AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS } from './agent-model-catalog-listing-waiters'

type Result = Parameters<typeof withAgentModelRouteModels>[2]

async function waitLiveModelsBounded(
  sync: NonNullable<ReturnType<typeof agentModelRouteLiveSync>>,
  deadline?: number
): Promise<ReadonlySet<string>> {
  if (deadline === undefined) {
    return sync.liveModels()
  }
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) {
    return sync.lastLiveModels()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      sync.liveModels(),
      new Promise<ReadonlySet<string>>((resolve) => {
        timer = setTimeout(() => resolve(sync.lastLiveModels()), remainingMs)
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

/** Every answer lists the agent's live routed models beside its own listing. */
export function withRoutedModelsInCatalog(
  service: AgentModelCatalogService
): AgentModelCatalogService {
  const add = async (
    agent: string,
    result: Result,
    preserveUnknown: boolean,
    deadline?: number
  ) => {
    const sync = agentModelRouteLiveSync()
    if (!sync || (result.origin === 'unknown' && result.listingInProgress)) {
      return result
    }
    const live = preserveUnknown
      ? sync.lastLiveModels()
      : await waitLiveModelsBounded(sync, deadline)
    return withAgentModelRouteModels(
      agentModelRouteSettings(),
      agent,
      result,
      live,
      preserveUnknown ? { preserveUnknown: true } : undefined
    )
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
        params.savedOnly === true || params.verifiedOnly === true || params.waitForListing !== true,
        params.deadline
      ),
    demandAndRead: async (params) => {
      const deadline = Math.min(
        params.deadline ?? Number.POSITIVE_INFINITY,
        Date.now() + AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS
      )
      return add(
        params.agent,
        await service.demandAndRead(params),
        params.savedOnly === true || params.verifiedOnly === true,
        deadline
      )
    }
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
  const live = await waitLiveModelsBounded(sync, Date.now() + 500)
  const merged = withAgentModelRouteModels(
    agentModelRouteSettings(),
    agent,
    { origin: 'live-session', models: options.models, fetchedAt: Date.now() },
    live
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
