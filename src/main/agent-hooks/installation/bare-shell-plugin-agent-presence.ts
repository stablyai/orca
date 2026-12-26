import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { detectLocalTuiAgentCliPresence } from './local-agent-cli-presence'

/** Agents whose plugins a plain shell may install, for a CLI the user types later. */
const BARE_SHELL_PLUGIN_AGENTS = ['opencode', 'opencode2', 'pi', 'omp'] as const

const PRESENCE_TTL_MS = 30_000
const FIRST_PROBE_WAIT_MS = 200

type OverrideSettings = Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined

type PresenceEntry = {
  key: string
  at: number
  agents: Promise<ReadonlySet<TuiAgent>>
  settled?: ReadonlySet<TuiAgent>
}

let cached: PresenceEntry | null = null

async function detect(settings: OverrideSettings): Promise<ReadonlySet<TuiAgent>> {
  const presence = await detectLocalTuiAgentCliPresence(BARE_SHELL_PLUGIN_AGENTS, settings, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  return new Set(BARE_SHELL_PLUGIN_AGENTS.filter((agent) => presence[agent]?.state === 'found'))
}

export function bareShellPluginPresence(settings: OverrideSettings): Readonly<PresenceEntry> {
  const key = JSON.stringify(BARE_SHELL_PLUGIN_AGENTS.map((a) => settings?.agentCmdOverrides?.[a]))
  const now = Date.now()
  if (!cached || cached.key !== key || now - cached.at > PRESENCE_TTL_MS) {
    const entry: PresenceEntry = {
      key,
      at: now,
      settled: cached?.key === key ? cached.settled : undefined,
      agents: detect(settings).catch((error: unknown) => {
        console.warn(
          '[agent-hooks] Agent CLI detection failed; skipping plain-shell plugins:',
          error
        )
        return new Set<TuiAgent>()
      })
    }
    void entry.agents.then((agents) => {
      entry.settled = agents
    })
    cached = entry
  }
  return cached
}

/** Plain shells can use stale results during refresh. A waiting pane keeps a late first probe. */
export function detectBareShellPluginAgentsOnPath(
  settings: OverrideSettings,
  files?: { probing?: PresenceEntry['agents'] }
): Promise<ReadonlySet<TuiAgent> | undefined> {
  const { agents, settled } = bareShellPluginPresence(settings)
  if (settled) {
    return Promise.resolve(settled)
  }
  if (!files) {
    return withTimeout(agents, FIRST_PROBE_WAIT_MS, new Set<TuiAgent>())
  }
  return withTimeout(agents, FIRST_PROBE_WAIT_MS, undefined).then((found) => {
    if (!found) {
      files.probing = agents
    }
    return found
  })
}
