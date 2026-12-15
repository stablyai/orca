import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentLaunchSettings } from '../../shared/agent-launch/choices/agent-launch-settings'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'

type SakanaHealth = { version: string; acp: boolean; credentialsConfigured: boolean }
type InstalledAgent = { id: TuiAgent; name: string; default: boolean } & Partial<SakanaHealth>
type InstalledAgentsResult = { agents: InstalledAgent[] }

export function enabledInstalledAgents(input: {
  agents: TuiAgent[]
  sakana?: SakanaHealth
  settings: Pick<AgentLaunchSettings, 'disabledTuiAgents' | 'defaultTuiAgent'> | null
}): InstalledAgent[] {
  const { settings, sakana } = input
  const disabled = new Set(settings?.disabledTuiAgents ?? [])
  return input.agents
    .filter((id) => !disabled.has(id))
    .map((id) => {
      const agent: InstalledAgent = {
        id,
        name: TUI_AGENT_DISPLAY_NAMES[id] ?? id,
        default: settings?.defaultTuiAgent === id
      }
      if (id === 'sakana' && sakana) {
        agent.version = sakana.version
        agent.acp = sakana.acp
        agent.credentialsConfigured = sakana.credentialsConfigured
      }
      return agent
    })
}

export const INSTALLED_AGENT_HANDLERS: Record<string, CommandHandler> = {
  'agent installed': async ({ flags, client, cwd, json }) => {
    const selector = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    const worktree = selector
      ? (
          await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
            worktree: selector,
            matchFolderWorkspaces: true
          })
        ).result.worktree
      : undefined
    const response = await readInstalledAgentsWithFallback(client, worktree)
    const agents = enabledInstalledAgents(response.result)
    printResult<InstalledAgentsResult>({ ...response, result: { agents } }, json, formatInstalled)
  }
}

export function readInstalledAgents(client: RuntimeClient, worktree?: RuntimeWorktreeRecord) {
  return client.call<{
    agents: TuiAgent[]
    sakana?: SakanaHealth
    settings: AgentLaunchSettings | null
  }>(
    'preflight.installedAgents',
    worktree ? { worktreeId: worktree.id, worktreeHostId: worktree.hostId } : {}
  )
}

async function readInstalledAgentsWithFallback(
  client: RuntimeClient,
  worktree?: RuntimeWorktreeRecord
) {
  try {
    return await readInstalledAgents(client, worktree)
  } catch (error) {
    if (!(error instanceof RuntimeClientError) || error.code !== 'method_not_found') {
      throw error
    }
    if (worktree && parseExecutionHostId(worktree.hostId)?.kind !== 'local') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update Orca on the connected host and the workspace host to list installed agents for a workspace.'
      )
    }
    const [response, settings] = await Promise.all([
      client.call<TuiAgent[]>(
        'preflight.detectAgents',
        worktree ? { worktreeId: worktree.id, worktreeHostId: worktree.hostId } : {}
      ),
      readAgentLaunchSettings(client)
    ])
    return { ...response, result: { agents: response.result, settings } }
  }
}

async function readAgentLaunchSettings(client: RuntimeClient): Promise<AgentLaunchSettings | null> {
  try {
    return (await client.call<{ settings: AgentLaunchSettings }>('settings.getAgentLaunch')).result
      .settings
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
      const label = `${agent.id.padEnd(20)} ${agent.name}${agent.default ? ' (default)' : ''}`
      if (!agent.version) {
        return label
      }
      const auth = agent.credentialsConfigured ? 'credentials configured' : 'login required'
      return `${label} ${agent.version} ${agent.acp ? 'ACP' : 'no ACP'} (${auth})`
    })
    .join('\n')
}
