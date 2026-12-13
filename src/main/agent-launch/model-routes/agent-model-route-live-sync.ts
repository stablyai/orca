import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  normalizeAgentModelRoutes,
  normalizeAgentModelRouteSources,
  routesFromLiveModels,
  type AgentModelRouteSettings,
  type AgentModelRouteSource,
  type AgentModelRoutes
} from '../../../shared/agent-launch/model-routes/agent-model-routes'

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

async function getJson<T>(url: string, headers: Record<string, string>): Promise<T> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`)
  }
  const body: T = await response.json()
  return body
}

type ResidencyModel = { id?: unknown; aliases?: unknown; state?: unknown }

/** A server's loaded models, by the short alias it serves each under where it names one. */
async function liveModels(source: AgentModelRouteSource): Promise<string[]> {
  const headers = await authHeader(source)
  const residency = await getJson<{ models?: ResidencyModel[] }>(
    `${source.baseUrl}/v1/models/residency`,
    headers
  ).catch(() => null)
  if (Array.isArray(residency?.models)) {
    return residency.models.flatMap((model) => {
      const alias = Array.isArray(model.aliases)
        ? model.aliases.find((a) => typeof a === 'string')
        : undefined
      const id = typeof alias === 'string' ? alias : model.id
      return typeof id === 'string' && model.state !== 'evicted' ? [id] : []
    })
  }
  const listed = await getJson<{ data?: { id?: unknown }[] }>(
    `${source.baseUrl}/v1/models`,
    headers
  )
  return (listed.data ?? []).flatMap((model) => (typeof model.id === 'string' ? [model.id] : []))
}

/** Keeps `agentModelRoutes` in step with the sources' live lists; a source that is down lists nothing
 *  but keeps its saved routes, so chats already on it still launch through their route. */
export function createAgentModelRouteLiveSync(deps: LiveSyncDeps) {
  let live = new Set<string>()
  let checkedAt = 0
  let pending: Promise<ReadonlySet<string>> | null = null
  const refresh = async (): Promise<ReadonlySet<string>> => {
    const settings = deps.settings()
    const sources = normalizeAgentModelRouteSources(settings.agentModelRouteSources)
    const answers = await Promise.all(
      sources.map(async (source) => ({
        source,
        models: await liveModels(source).catch(() => null)
      }))
    )
    const saved = normalizeAgentModelRoutes(settings.agentModelRoutes)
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
          (route) => !next[agent]?.some((r) => r.model === route.model)
        )
        if (kept.length) {
          next[agent] = [...(next[agent] ?? []), ...kept]
        }
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(saved)) {
      deps.saveRoutes(next)
    }
    live = new Set(reached.flatMap((answer) => answer.models))
    checkedAt = Date.now()
    return live
  }
  return {
    /** The routed models live now, re-read when the last answer is older than the TTL. */
    liveModels(): Promise<ReadonlySet<string>> {
      if (Date.now() - checkedAt < LIVE_TTL_MS) {
        return Promise.resolve(live)
      }
      pending ??= refresh()
        .catch(() => live)
        .finally(() => {
          pending = null
        })
      return pending
    },
    /** The last answer, for synchronous reads. */
    lastLiveModels: (): ReadonlySet<string> => live
  }
}
