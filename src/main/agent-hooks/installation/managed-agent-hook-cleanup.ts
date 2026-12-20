import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  MANAGED_AGENT_HOOK_ASYNC_REMOVERS,
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_STATUS_READERS
} from './managed-agent-hook-registry'
import { clearManagedAgentHookOutcomes } from './managed-agent-hook-status-report'

export type ManagedAgentHookRemoveOptions = {
  agents?: readonly AgentHookTarget[]
  launchSettings?: AgentLaunchProfileSettings
}

export type ManagedAgentHookCleanupOptions = ManagedAgentHookRemoveOptions & {
  keepSharedEntries?: boolean
}

export type ManagedAgentHookCleanupResult = {
  statuses: AgentHookInstallStatus[]
  removedAgents: AgentHookTarget[]
  failedAgents: AgentHookTarget[]
  retainedSharedAgents: AgentHookTarget[]
}

const ASYNC_REMOVER_AGENTS = new Set<AgentHookTarget>(
  MANAGED_AGENT_HOOK_ASYNC_REMOVERS.map(([agent]) => agent)
)

const errorStatus = (agent: AgentHookTarget, error: unknown): AgentHookInstallStatus => ({
  agent,
  state: 'error',
  configPath: '',
  managedHooksPresent: false,
  detail: error instanceof Error ? error.message : String(error)
})

const selectEntries = <T extends readonly [AgentHookTarget, unknown]>(
  entries: readonly T[],
  agents?: readonly AgentHookTarget[]
): readonly T[] => {
  if (!agents) {
    return entries
  }
  const allowed = new Set(agents)
  return entries.filter(([agent]) => allowed.has(agent))
}

export async function removeManagedAgentHooksAsync(
  options: ManagedAgentHookRemoveOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const selected = selectEntries(MANAGED_AGENT_HOOK_ASYNC_REMOVERS, options.agents)
  if (selected.length > 0) {
    clearManagedAgentHookOutcomes(selected.map(([agent]) => agent))
  }
  return await Promise.all(
    selected.map(async ([agent, remove]) => {
      try {
        return await remove()
      } catch (error) {
        return errorStatus(agent, error)
      }
    })
  )
}

export async function getManagedAgentHookStatuses(
  options: Pick<ManagedAgentHookRemoveOptions, 'agents'> = {}
): Promise<AgentHookInstallStatus[]> {
  return await Promise.all(
    selectEntries(MANAGED_AGENT_HOOK_STATUS_READERS, options.agents).map(
      async ([agent, getStatus]) => {
        try {
          return await getStatus()
        } catch (error) {
          return errorStatus(agent, error)
        }
      }
    )
  )
}

/** Explicit off cleanup: runs before saving off, bypasses grant filtering, and routes Grok through peer-safe removal. */
export async function runManagedAgentHookCleanup(
  options: ManagedAgentHookCleanupOptions,
  removeSync: (options: ManagedAgentHookRemoveOptions) => Promise<AgentHookInstallStatus[]>
): Promise<ManagedAgentHookCleanupResult> {
  const scope = selectEntries(MANAGED_AGENT_HOOK_REMOVERS, options.agents).map(([agent]) => agent)
  if (scope.length === 0) {
    return { statuses: [], removedAgents: [], failedAgents: [], retainedSharedAgents: [] }
  }
  if (options.keepSharedEntries) {
    const statuses = await getManagedAgentHookStatuses({ agents: scope })
    return {
      statuses,
      removedAgents: [...scope],
      failedAgents: [],
      retainedSharedAgents: statuses.filter((s) => s.managedHooksPresent).map((s) => s.agent)
    }
  }
  const syncAgents = scope.filter((a) => !ASYNC_REMOVER_AGENTS.has(a))
  const asyncAgents = scope.filter((a) => ASYNC_REMOVER_AGENTS.has(a))
  const syncResults = syncAgents.length
    ? await removeSync({ agents: syncAgents, launchSettings: options.launchSettings })
    : []
  const asyncResults = asyncAgents.length
    ? await removeManagedAgentHooksAsync({
        agents: asyncAgents,
        launchSettings: options.launchSettings
      })
    : []
  const byAgent = new Map([...syncResults, ...asyncResults].map((s) => [s.agent, s]))
  const statuses = scope.flatMap((a) => (byAgent.has(a) ? [byAgent.get(a)!] : []))
  const retainedSharedAgents = asyncResults
    .filter((s) => s.managedHooksPresent && s.state !== 'error')
    .map((s) => s.agent)
  const retained = new Set(retainedSharedAgents)
  const removedAgents: AgentHookTarget[] = []
  const failedAgents: AgentHookTarget[] = []
  for (const s of statuses) {
    if (s.state === 'error' || (s.managedHooksPresent && !retained.has(s.agent))) {
      failedAgents.push(s.agent)
    } else {
      removedAgents.push(s.agent)
    }
  }
  return { statuses, removedAgents, failedAgents, retainedSharedAgents }
}
