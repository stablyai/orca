import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentLaunchSettings } from '#shared/agent-launch/choices/agent-launch-settings'
import type { ShownWorktree } from '#shared/rpc-contract/workspaces/worktree-rpc-results'
import type { InstalledCustomCliAgent } from '#shared/rpc-contract/preflight/preflight-rpc-results'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'

type InstalledAgent = {
  id: string
  name: string
  default: boolean
  custom?: true
  copyOf?: TuiAgent
}
type InstalledAgentsResult = { agents: InstalledAgent[] }

export const INSTALLED_AGENT_HANDLERS: Record<string, CommandHandler> = {
  'agent installed': async ({ flags, client, cwd, json }) => {
    const selector = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    const worktree = selector
      ? (
          await client.call('worktree.show', {
            worktree: selector,
            matchFolderWorkspaces: true
          })
        ).result.worktree
      : undefined
    const response = await readInstalledAgentsWithFallback(client, worktree)
    const { settings } = response.result
    // Launch refuses agents turned off in Settings → Agents, so they are not offered here.
    const disabled = new Set(settings?.disabledTuiAgents ?? [])
    const installed = response.result.agents.filter((id) => !disabled.has(id))
    // A copy runs its base agent's CLI, so it is offered wherever that agent is.
    const copies = (response.result.copies ?? [])
      .filter((copy) => installed.includes(copy.agent))
      .map((copy) => ({ id: copy.id, name: copy.name, default: false, copyOf: copy.agent }))
    const builtInAgents: InstalledAgent[] = installed.map((id) => ({
      id,
      name: TUI_AGENT_DISPLAY_NAMES[id] ?? id,
      default: settings?.defaultTuiAgent === id
    }))
    const seen = new Set(builtInAgents.map((agent) => agent.id))
    const customCliAgents: InstalledAgent[] = (response.result.customCliAgents ?? [])
      .filter((entry: InstalledCustomCliAgent) => !seen.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        default: false,
        custom: true as const
      }))
    printResult<InstalledAgentsResult>(
      { ...response, result: { agents: [...builtInAgents, ...copies, ...customCliAgents] } },
      json,
      formatInstalled
    )
  }
}

export function readInstalledAgents(client: RuntimeClient, worktree?: ShownWorktree) {
  return client.call(
    'preflight.installedAgents',
    worktree ? { worktreeId: worktree.id, worktreeHostId: worktree.hostId } : {}
  )
}

async function readInstalledAgentsWithFallback(client: RuntimeClient, worktree?: ShownWorktree) {
  try {
    return await readInstalledAgents(client, worktree)
  } catch (error) {
    if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_268)) {
      throw error
    }
    if (worktree && parseExecutionHostId(worktree.hostId)?.kind !== 'local') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update Orca on the connected host and the workspace host to list installed agents for a workspace.'
      )
    }
    const [response, settings] = await Promise.all([
      client.call<Extract<RpcResultByMethod['preflight.detectAgents'], readonly unknown[]>>(
        'preflight.detectAgents',
        worktree ? { worktreeId: worktree.id, worktreeHostId: worktree.hostId } : {}
      ),
      readAgentLaunchSettings(client)
    ])
    return {
      ...response,
      result: {
        agents: response.result,
        customCliAgents: undefined,
        copies: undefined,
        settings
      }
    }
  }
}

async function readAgentLaunchSettings(client: RuntimeClient): Promise<AgentLaunchSettings | null> {
  try {
    return (await client.call('settings.getAgentLaunch')).result.settings
  } catch {
    // Hosts without this method still list detected agents, unfiltered.
    return null
  }
}

function formatInstalled({ agents }: InstalledAgentsResult): string {
  if (agents.length === 0) {
    return 'No enabled agent CLIs found on this host.'
  }
  return agents
    .map((agent) => {
      const suffix = agent.copyOf
        ? ` (copy of ${TUI_AGENT_DISPLAY_NAMES[agent.copyOf] ?? agent.copyOf})`
        : agent.default
          ? ' (default)'
          : agent.custom
            ? ' (custom CLI)'
            : ''
      return `${agent.id.padEnd(20)} ${agent.name}${suffix}`
    })
    .join('\n')
}
