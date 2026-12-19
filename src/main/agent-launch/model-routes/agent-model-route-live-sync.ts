import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  agentModelRouteLiveKey,
  normalizeAgentModelRoutes,
  normalizeAgentModelRouteSources,
  routesFromLiveModels,
  type AgentModelRouteSettings,
  type AgentModelRouteSource,
  type AgentModelRoutes
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import type { AgentModelRouteLiveModel } from '../../../shared/agent-launch/model-routes/agent-model-route-labels'

const LIVE_TTL_MS = 15_000
const FETCH_TIMEOUT_MS = 2_500

type LiveSyncDeps = {
  settings: () => AgentModelRouteSettings
  saveRoutes: (routes: AgentModelRoutes) => void
}

async function authHeader(source: AgentModelRouteSource): Promise<Record<string, string>> {
  if (!source.apiKeyFile) {
    return {}
  }
  const path = source.apiKeyFile.replace(/^~(?=\/|$)/, homedir())
  const key = (await readFile(path, 'utf8')).trim()
  return key ? { Authorization: `Bearer ${key}` } : {}
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '127.0.0.1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  )
}

async function getJson<T>(url: string, headers: Record<string, string>): Promise<T> {
  if (headers.Authorization) {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
      throw new Error(`Refusing to send API key over unencrypted HTTP to ${parsed.hostname}`)
    }
  }
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`)
  }
  const body: T = await response.json()
  return body
}

type ResidencyModel = { id?: unknown; model_path?: unknown; aliases?: unknown; state?: unknown }
type ListedModel = {
  id?: unknown
  speculative_decoding?: { method?: unknown; runtime_state?: unknown } | null
  [field: string]: unknown
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function runsMtp(model: ListedModel | undefined): boolean {
  const spec = model?.speculative_decoding
  return spec?.method === 'mtp' && spec.runtime_state === 'active'
}

function isPathAliasOf(pathId: string, shortId: string): boolean {
  const base = pathId.slice(pathId.lastIndexOf('/') + 1).toLowerCase()
  const short = shortId.toLowerCase()
  return base === short || base.startsWith(`${short}-`) || base.startsWith(`${short}_`)
}

/** Listed entries alike in every field but the id whose path basename matches the short alias are
 *  one model under two names; distinct model names with identical metadata are kept separate. */
function shadowsByLikeness(listed: readonly ListedModel[]): AgentModelRouteLiveModel[] {
  const fingerprint = ({ id: _id, created: _created, ...rest }: ListedModel) => JSON.stringify(rest)
  const models = listed.flatMap((model) => (str(model.id) ? [model] : []))
  const shadowed = new Set(
    models
      .filter(
        (model) =>
          String(model.id).includes('/') &&
          models.some(
            (other) =>
              !String(other.id).includes('/') &&
              isPathAliasOf(String(model.id), String(other.id)) &&
              fingerprint(other) === fingerprint(model)
          )
      )
      .map((model) => String(model.id))
  )
  return models
    .filter((model) => !shadowed.has(String(model.id)))
    .map((model) => {
      const id = String(model.id)
      const shadows = models
        .filter(
          (other) =>
            shadowed.has(String(other.id)) &&
            isPathAliasOf(String(other.id), id) &&
            fingerprint(other) === fingerprint(model)
        )
        .map((other) => String(other.id))
      return {
        id,
        ...(runsMtp(model) ? { mtp: true } : {}),
        ...(shadows.length ? { shadows, path: shadows[0] } : {})
      }
    })
}

/** What `/v1/models/residency` and `/v1/models` say is loaded, one entry per model, named by its
 *  alias; without the model list the answer would relabel routes, so it counts as unreached. */
export function liveModelsFromAnswers(
  residency: { models?: ResidencyModel[] } | null,
  listed: { data?: ListedModel[] } | null
): AgentModelRouteLiveModel[] {
  if (!listed || !Array.isArray(listed.data)) {
    throw new Error('the server listed no models')
  }
  const data = listed.data
  if (Array.isArray(residency?.models)) {
    return residency.models.flatMap((model): AgentModelRouteLiveModel[] => {
      const canonical = str(model.id)
      const aliases = Array.isArray(model.aliases) ? model.aliases.flatMap((a) => str(a) ?? []) : []
      const id = aliases[0] ?? canonical
      if (!id || model.state === 'evicted') {
        return []
      }
      const names = [canonical, ...aliases].filter((name): name is string => !!name)
      const shadows = names.filter((name) => name !== id)
      const path = str(model.model_path)
      return [
        {
          id,
          ...(path ? { path } : {}),
          ...(runsMtp(data.find((entry) => names.includes(String(entry.id)))) ? { mtp: true } : {}),
          ...(shadows.length ? { shadows } : {})
        }
      ]
    })
  }
  return shadowsByLikeness(data)
}

/** A server's loaded models, by the short alias it serves each under where it names one. */
async function liveModels(source: AgentModelRouteSource): Promise<AgentModelRouteLiveModel[]> {
  const headers = await authHeader(source)
  const [residency, listed] = await Promise.all([
    getJson<{ models?: ResidencyModel[] }>(`${source.baseUrl}/v1/models/residency`, headers).catch(
      () => null
    ),
    getJson<{ data?: ListedModel[] }>(`${source.baseUrl}/v1/models`, headers).catch(() => null)
  ])
  return liveModelsFromAnswers(residency, listed)
}

/** Keeps `agentModelRoutes` in step with the sources' live lists; a source that is down lists nothing
 *  but keeps its saved routes, so chats already on it still launch through their route. */
export function createAgentModelRouteLiveSync(deps: LiveSyncDeps) {
  let live = new Set<string>()
  let checkedAt = 0
  let lastSourcesKey: string | null = null
  let pending: Promise<ReadonlySet<string>> | null = null
  let pendingSourcesKey: string | null = null
  let generation = 0

  const currentSourcesKey = (): string =>
    JSON.stringify(normalizeAgentModelRouteSources(deps.settings().agentModelRouteSources))

  const runRefresh = (sourcesKey: string): Promise<ReadonlySet<string>> => {
    const gen = ++generation
    const request = (async (): Promise<ReadonlySet<string>> => {
      const settings = deps.settings()
      const sources = normalizeAgentModelRouteSources(settings.agentModelRouteSources)
      const answers = await Promise.all(
        sources.map(async (source) => ({
          source,
          models: await liveModels(source).catch(() => null)
        }))
      )
      if (gen !== generation) {
        return pending ?? live
      }
      const saved = normalizeAgentModelRoutes(deps.settings().agentModelRoutes)
      const reached = answers.flatMap((answer) =>
        answer.models ? [{ ...answer, models: answer.models }] : []
      )
      const next = routesFromLiveModels(reached)
      // Routes of sources that did not answer stay as saved.
      const unreached = new Set(
        answers.filter((answer) => !answer.models).map((answer) => answer.source)
      )
      for (const source of unreached) {
        for (const agent of source.agents) {
          const kept = (saved[agent] ?? []).filter(
            (route) =>
              route.source === source.id && !next[agent]?.some((r) => r.model === route.model)
          )
          if (kept.length) {
            next[agent] = [...(next[agent] ?? []), ...kept]
          }
        }
      }
      if (JSON.stringify(next) !== JSON.stringify(saved)) {
        deps.saveRoutes(next)
      }
      live = new Set(
        reached.flatMap((answer) =>
          answer.models.map((model) => agentModelRouteLiveKey(answer.source.id, model.id))
        )
      )
      checkedAt = Date.now()
      lastSourcesKey = sourcesKey
      return live
    })()
      .catch(() => live)
      .finally(() => {
        if (pending === request) {
          pending = null
          pendingSourcesKey = null
        }
      })
    pending = request
    pendingSourcesKey = sourcesKey
    return request
  }

  return {
    /** The routed models live now, re-read when sources changed or the last answer is older than the TTL. */
    liveModels(): Promise<ReadonlySet<string>> {
      const sourcesKey = currentSourcesKey()
      if (sourcesKey === lastSourcesKey && Date.now() - checkedAt < LIVE_TTL_MS) {
        return Promise.resolve(live)
      }
      if (pending && pendingSourcesKey === sourcesKey) {
        return pending
      }
      return runRefresh(sourcesKey)
    },
    /** Forces a fresh poll of the current sources (joining an in-flight poll for the same sources). */
    refresh(): Promise<ReadonlySet<string>> {
      const sourcesKey = currentSourcesKey()
      if (pending && pendingSourcesKey === sourcesKey) {
        return pending
      }
      return runRefresh(sourcesKey)
    },
    /** The last answer, for synchronous reads. */
    lastLiveModels: (): ReadonlySet<string> => live
  }
}
