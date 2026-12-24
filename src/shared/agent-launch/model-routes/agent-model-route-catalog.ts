import { isTuiAgent } from '../catalog/tui-agent-config'
import type { AgentSessionModelCatalogResult } from '../../agent-session/agent-session-model-catalog-wire'
import {
  agentModelRoute,
  normalizeAgentModelRoutes,
  withAgentModelRouteCommand,
  type AgentModelRoute,
  type AgentModelRouteSettings
} from './agent-model-routes'

type RouteSettings = AgentModelRouteSettings & {
  agentCmdOverrides?: Partial<Record<string, string>>
}

function namesShadow(agent: string, modelId: string, route: AgentModelRoute): boolean {
  const source = route.source
  if (agent === 'pi' && source && !modelId.startsWith(`${source}/`)) {
    return false
  }
  const custom = agent === 'hermes' ? /^custom:([^:]+):/.exec(modelId)?.[1] : undefined
  const sourceOwnsCustom =
    source &&
    custom &&
    (source === custom || source.startsWith(`${custom}-`) || custom.startsWith(`${source}-`))
  return (route.shadows ?? []).some(
    (shadow) =>
      modelId === shadow ||
      (source !== undefined &&
        (modelId === `${source}:${shadow}` || modelId === `${source}/${shadow}`)) ||
      (sourceOwnsCustom && modelId === `custom:${custom}:${shadow}`)
  )
}

export function agentModelRouteLiveKey(sourceId: string, servedModelId: string): string {
  return `${sourceId}\0${servedModelId}`
}

function isRouteLive(route: AgentModelRoute, live: ReadonlySet<string>): boolean {
  const served = route.served ?? route.model
  return route.source
    ? live.has(agentModelRouteLiveKey(route.source, served)) || live.has(served)
    : live.has(served)
}

/** Lists the routed models `live` holds beside what the agent's own listing found.
 *  Leaves an `unknown` catalog alone while listing is still running or on passive/saved reads,
 *  so routed models never masquerade as a complete probe list and lock out OpenCode/Pi models. */
export function withAgentModelRouteModels(
  settings: RouteSettings | null | undefined,
  agent: string,
  catalog: AgentSessionModelCatalogResult,
  live: ReadonlySet<string>,
  options?: { preserveUnknown?: boolean }
): AgentSessionModelCatalogResult {
  if (
    catalog.origin === 'unknown' &&
    (options?.preserveUnknown === true || catalog.listingInProgress === true)
  ) {
    return catalog
  }
  const routes = isTuiAgent(agent)
    ? normalizeAgentModelRoutes(settings?.agentModelRoutes)[agent]?.filter((route) =>
        isRouteLive(route, live)
      )
    : undefined
  if (!routes?.length) {
    return catalog
  }
  const routeById = new Map(routes.map((route) => [route.model, route]))
  const toEfforts = (efforts: readonly string[] | undefined) =>
    (efforts ?? []).map((value) => ({
      value,
      label: value.charAt(0).toUpperCase() + value.slice(1)
    }))
  const listed =
    catalog.origin === 'unknown'
      ? []
      : catalog.models
          .filter((model) => !routes.some((route) => namesShadow(agent, model.id, route)))
          .map((model) => {
            const route = routeById.get(model.id)
            if (!route) {
              return model
            }
            const routeEfforts = toEfforts(route.efforts)
            return {
              ...model,
              label: route.label,
              ...(routeEfforts.length ? { efforts: routeEfforts } : {})
            }
          })
  const extra = routes
    .filter((route) => !listed.some((model) => model.id === route.model))
    .map((route) => ({
      id: route.model,
      label: route.label,
      isDefault: false,
      efforts: toEfforts(route.efforts)
    }))
  if (catalog.origin !== 'unknown') {
    return { ...catalog, models: [...listed, ...extra] }
  }
  const { origin: _unknown, ...rest } = catalog
  return {
    ...rest,
    origin: 'probe',
    models: extra,
    fetchedAt: Date.now(),
    listingNamesConfiguredModel: false
  }
}

type RoutedSessionBasis<S> = {
  record: { provider: string; options?: Readonly<Record<string, string>> }
  commandSettings(): S
}

/** A chat's command settings: the model it was saved with pins its endpoint for its whole life. */
export function routedSessionCommandSettings<S extends RouteSettings>(
  basis: RoutedSessionBasis<S>
): () => S {
  return () =>
    withAgentModelRouteCommand(
      basis.commandSettings(),
      basis.record.provider,
      basis.record.options?.model
    )
}

/** A chat's command settings and the env its route adds, both by the model it was saved with. */
export function routedSessionLaunch<S extends RouteSettings>(basis: RoutedSessionBasis<S>) {
  return {
    resolveCommandSettings: routedSessionCommandSettings(basis),
    resolveRouteEnv: (): Record<string, string> | undefined =>
      agentModelRoute(basis.commandSettings(), basis.record.provider, basis.record.options?.model)
        ?.env
  }
}
