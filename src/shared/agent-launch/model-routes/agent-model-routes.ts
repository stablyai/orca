import { isTuiAgent } from '../catalog/tui-agent-config'
import { analyzeChoiceArgs } from '../choices/agent-choice-args-analysis'
import type { AgentStartupShell } from '../startup/tui-agent-startup-shell'
import type { TuiAgent } from '../catalog/tui-agent'
import { agentModelRouteNames, type AgentModelRouteLiveModel } from './agent-model-route-labels'

/** A model an agent reaches through its own launch command (a local server's wrapper, say). */
export type AgentModelRoute = {
  model: string
  label: string
  command: string
  /** The id the server lists, when the agent names the model differently (Pi's `provider/id`). */
  served?: string
  /** Launch env the wrapper really runs with (a Hermes profile's HERMES_HOME), so Orca's own
   *  bookkeeping for the chat, such as where its tools find their identity, uses the same folder. */
  env?: Record<string, string>
  /** Other ids the server lists for this same model; the agent's own listing of them is hidden. */
  shadows?: string[]
  /** The route source (server) it came from; a chat may switch among one source's models. */
  source?: string
  /** Reasoning effort levels the route accepts (e.g. low, medium, high). */
  efforts?: string[]
}

// These agents pick models as `provider/id`; the source id is the provider their wrapper config names.
const PROVIDER_QUALIFIED_AGENTS: ReadonlySet<TuiAgent> = new Set([
  'pi',
  'omp',
  'opencode',
  'opencode2'
])

export type AgentModelRoutes = Partial<Record<TuiAgent, AgentModelRoute[]>>

/** A local OpenAI-compatible server whose loaded models every listed agent offers. `command`
 *  names the launch with `{agent}` and `{model}` placeholders. */
export type AgentModelRouteSource = {
  id: string
  label: string
  baseUrl: string
  apiKeyFile?: string
  agents: TuiAgent[]
  command: string
  env?: Record<string, string>
  /** Menu names by model id or path, for models the derived names get wrong. */
  labels?: Record<string, string>
  /** Optional allowlist of served model ids to expose (drops draft/helper models). */
  models?: string[]
  /** Reasoning effort levels offered in the picker for this source's models. */
  efforts?: string[]
}

export type AgentModelRouteSettings = {
  agentModelRouteSources?: AgentModelRouteSource[]
  /** Host-written from the sources' live lists, so every launch path resolves routes synchronously. */
  agentModelRoutes?: AgentModelRoutes
}

type RouteSettings = AgentModelRouteSettings & {
  agentCmdOverrides?: Partial<Record<TuiAgent, string>>
}

type RouteFields = Partial<Record<keyof AgentModelRoute, unknown>>
type SourceFields = { [K in keyof AgentModelRouteSource]?: unknown }

// Model ids are spliced into a launch command, so only plain id characters are routed.
const ROUTABLE_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/
const EFFORT_ID = /^[a-z0-9][a-z0-9_-]*$/

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function stringMap(value: unknown, keyPattern: RegExp): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => keyPattern.test(entry[0]) && typeof entry[1] === 'string'
  )
  return entries.length ? Object.fromEntries(entries) : undefined
}

function tokenList(value: unknown, pattern: RegExp, lower = false): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const items = [
    ...new Set(
      value
        .map((id) => (lower ? text(id).toLowerCase() : text(id)))
        .filter((id) => pattern.test(id))
    )
  ]
  return items.length ? items : undefined
}

function routeEnv(value: unknown): { env?: Record<string, string> } {
  const env = stringMap(value, ENV_NAME)
  return env ? { env } : {}
}

export function normalizeAgentModelRoutes(value: unknown): AgentModelRoutes {
  const normalized: AgentModelRoutes = {}
  if (!value || typeof value !== 'object') {
    return normalized
  }
  for (const [agent, routes] of Object.entries(value)) {
    if (!isTuiAgent(agent) || !Array.isArray(routes)) {
      continue
    }
    const kept = routes.flatMap((route: RouteFields | null): AgentModelRoute[] => {
      const model = text(route?.model)
      const command = text(route?.command)
      const served = text(route?.served)
      const routeSource = text(route?.source)
      const shadows = tokenList(route?.shadows, ROUTABLE_MODEL_ID)
      const efforts = tokenList(route?.efforts, EFFORT_ID, true)
      return ROUTABLE_MODEL_ID.test(model) && command
        ? [
            {
              model,
              label: text(route?.label) || model,
              command,
              ...(served ? { served } : {}),
              ...routeEnv(route?.env),
              ...(shadows ? { shadows } : {}),
              ...(routeSource ? { source: routeSource } : {}),
              ...(efforts ? { efforts } : {})
            }
          ]
        : []
    })
    if (kept.length) {
      normalized[agent] = kept
    }
  }
  return normalized
}

export function normalizeAgentModelRouteSources(value: unknown): AgentModelRouteSource[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((source: SourceFields | null): AgentModelRouteSource[] => {
    const id = text(source?.id)
    const baseUrl = text(source?.baseUrl)
    const command = text(source?.command)
    const agents = Array.isArray(source?.agents) ? source.agents.filter(isTuiAgent) : []
    if (!id || !/^https?:\/\//.test(baseUrl) || !command || agents.length === 0) {
      return []
    }
    const apiKeyFile = text(source?.apiKeyFile)
    const labels = stringMap(source?.labels, ROUTABLE_MODEL_ID)
    const models = tokenList(source?.models, ROUTABLE_MODEL_ID)
    const efforts = tokenList(source?.efforts, EFFORT_ID, true)
    return [
      {
        id,
        label: text(source?.label) || id,
        baseUrl: baseUrl.replace(/\/+$/, ''),
        ...(apiKeyFile ? { apiKeyFile } : {}),
        agents,
        command,
        ...routeEnv(source?.env),
        ...(labels ? { labels } : {}),
        ...(models ? { models } : {}),
        ...(efforts ? { efforts } : {})
      }
    ]
  })
}

/** Each source's live models, offered under each of its agents; the first source to name a model wins. */
export function routesFromLiveModels(
  live: readonly { source: AgentModelRouteSource; models: readonly AgentModelRouteLiveModel[] }[]
): AgentModelRoutes {
  const routes: AgentModelRoutes = {}
  for (const { source, models } of live) {
    const allowed = source.models?.length ? new Set(source.models) : null
    const selected = allowed ? models.filter((model) => allowed.has(model.id)) : models
    const names = agentModelRouteNames(selected, source.labels)
    for (const agent of source.agents) {
      const list = (routes[agent] ??= [])
      for (const { id: served, shadows } of selected) {
        const model = PROVIDER_QUALIFIED_AGENTS.has(agent) ? `${source.id}/${served}` : served
        const keptShadows = tokenList(shadows, ROUTABLE_MODEL_ID)
        if (ROUTABLE_MODEL_ID.test(model) && !list.some((route) => route.model === model)) {
          list.push({
            model,
            label: `${names.get(served) ?? served} · ${source.label}`,
            command: source.command.replaceAll('{agent}', agent).replaceAll('{model}', served),
            ...(model !== served ? { served } : {}),
            ...(source.env ? { env: { ...source.env } } : {}),
            ...(keptShadows ? { shadows: keptShadows } : {}),
            source: source.id,
            ...(source.efforts?.length ? { efforts: [...source.efforts] } : {})
          })
        }
      }
    }
  }
  return routes
}

export function agentModelRoute(
  settings: RouteSettings | null | undefined,
  agent: string,
  model: string | null | undefined
): AgentModelRoute | undefined {
  const id = model?.trim()
  if (!id || !isTuiAgent(agent)) {
    return undefined
  }
  return normalizeAgentModelRoutes(settings?.agentModelRoutes)[agent]?.find(
    (route) => route.model === id
  )
}

/** The settings a launch of `model` reads: its route's command replaces the agent's Command setting. */
export function withAgentModelRouteCommand<S extends RouteSettings>(
  settings: S,
  agent: string,
  model: string | null | undefined
): S {
  const route = agentModelRoute(settings, agent, model)
  if (!route) {
    return settings
  }
  return {
    ...settings,
    agentCmdOverrides: { ...settings.agentCmdOverrides, [agent]: route.command }
  }
}

export function agentModelRouteEndpoint(route: AgentModelRoute | undefined): string | undefined {
  return route && (route.source ? `source:${route.source}` : `command:${route.command}`)
}

/** A chat keeps the endpoint it started on: a pick may not cross into or out of a route's server. */
export function crossesAgentModelRoute(
  settings: RouteSettings | null | undefined,
  agent: string,
  from: string | null | undefined,
  to: string | null | undefined,
  launchedEndpoint?: string | null
): boolean {
  if (launchedEndpoint === undefined && (!from || from === to)) {
    return false
  }
  const fromEndpoint =
    launchedEndpoint !== undefined
      ? (launchedEndpoint ?? undefined)
      : agentModelRouteEndpoint(agentModelRoute(settings, agent, from))
  return fromEndpoint !== agentModelRouteEndpoint(agentModelRoute(settings, agent, to))
}

/** The model a terminal launch names: its chosen option, else a `--model` or `-m` in its arguments. */
export function launchModelFromArgs(
  agent: TuiAgent,
  args: string | null | undefined,
  shell: AgentStartupShell
): string | undefined {
  if (!args) {
    return undefined
  }
  const values = analyzeChoiceArgs(agent, args, [shell]).occurrences.filter(
    (entry) => entry.key === 'model' && entry.source
  )
  return values.length === 1 ? values[0].value : undefined
}

export {
  agentModelRouteLiveKey,
  routedSessionCommandSettings,
  routedSessionLaunch,
  withAgentModelRouteModels
} from './agent-model-route-catalog'
