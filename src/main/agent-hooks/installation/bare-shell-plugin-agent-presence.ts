import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  agentHookSettingsForOtherHost,
  isAgentHookWriteAllowed,
  type AgentHookWriteSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { detectLocalTuiAgentCliPresence } from './local-agent-cli-presence'

/** Agents whose plugins a plain shell may install, for a CLI the user types later. */
const BARE_SHELL_PLUGIN_AGENTS = ['opencode', 'opencode2', 'pi', 'omp'] as const
type BareShellPluginAgent = (typeof BARE_SHELL_PLUGIN_AGENTS)[number]

const PRESENCE_TTL_MS = 30_000
const FIRST_PROBE_WAIT_MS = 200

type OverrideSettings =
  | (Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> & NonNullable<AgentHookWriteSettings>)
  | null
  | undefined

type PresenceEntry = {
  key: string
  at: number
  agents: Promise<ReadonlySet<TuiAgent>>
  settled?: ReadonlySet<TuiAgent>
}

// Native and WSL share a probe when their candidate lists and overrides agree.
const recentProbes: PresenceEntry[] = []

async function detect(
  candidates: readonly BareShellPluginAgent[],
  settings: OverrideSettings
): Promise<ReadonlySet<TuiAgent>> {
  const presence = await detectLocalTuiAgentCliPresence(candidates, settings, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  return new Set(candidates.filter((agent) => presence[agent]?.state === 'found'))
}

/**
 * CLIs on this host's PATH; plain shells install plugins only for these (#43445).
 * Stale results serve while a refresh runs; a slow first probe yields an empty set.
 */
export function detectBareShellPluginAgentsOnPath(
  settings: OverrideSettings,
  options?: { isWsl?: boolean }
): Promise<ReadonlySet<TuiAgent>> {
  const effectiveSettings = options?.isWsl ? agentHookSettingsForOtherHost(settings) : settings
  const candidates = BARE_SHELL_PLUGIN_AGENTS.filter((agent) =>
    isAgentHookWriteAllowed(effectiveSettings, agent)
  )
  if (candidates.length === 0) {
    return Promise.resolve(new Set<TuiAgent>())
  }
  const key = JSON.stringify(candidates.map((a) => [a, settings?.agentCmdOverrides?.[a]]))
  const now = Date.now()
  const index = recentProbes.findIndex((probe) => probe.key === key)
  let entry = index === -1 ? undefined : recentProbes.splice(index, 1)[0]
  if (!entry || now - entry.at > PRESENCE_TTL_MS) {
    const nextEntry: PresenceEntry = {
      key,
      at: now,
      settled: entry?.settled,
      agents: detect(candidates, settings).catch((error: unknown) => {
        console.warn(
          '[agent-hooks] Agent CLI detection failed; skipping plain-shell plugins:',
          error
        )
        return new Set<TuiAgent>()
      })
    }
    void nextEntry.agents.then((agents) => {
      nextEntry.settled = agents
    })
    entry = nextEntry
  }
  recentProbes.unshift(entry)
  if (recentProbes.length > 2) {
    recentProbes.pop()
  }
  return entry.settled
    ? Promise.resolve(entry.settled)
    : withTimeout(entry.agents, FIRST_PROBE_WAIT_MS, new Set<TuiAgent>())
}
