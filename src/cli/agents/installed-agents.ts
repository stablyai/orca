import { getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentLaunchSettings } from '../../shared/agent-launch/choices/agent-launch-settings'
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { getAgentSessionOptionLaunchCatalog } from '../../shared/agent-session/options/agent-session-option-catalog'
import { BOT_AGENTS } from '../../shared/bots/bot-agents'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'

export function agentCapabilities(id: TuiAgent) {
  const chat = isNativeChatAgent(id)
  const modelSelection = Boolean(
    getAgentSessionOptionLaunchCatalog(id)?.supportsWorkerLaunchPreferences
  )
  const bot = BOT_AGENTS.some((agent) => agent === id)
  return { chat, bot, modelSelection, modelListing: chat && modelSelection }
}

type InstalledAgent = {
  id: TuiAgent
  name: string
  default: boolean
  capabilities?: ReturnType<typeof agentCapabilities>
}
type InstalledAgentsResult = { agents: InstalledAgent[] }

export const INSTALLED_AGENT_HANDLERS: Record<string, CommandHandler> = {
  'agent installed': async ({ flags, client, cwd, json }) => {
    const supports = getOptionalStringFlagAllowingEmpty(flags, 'supports')
    if (supports !== undefined && supports !== 'chat' && supports !== 'bot') {
      throw new RuntimeClientError('invalid_argument', '--supports must be chat or bot')
    }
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
    const { settings } = response.result
    // Launch refuses agents turned off in Settings → Agents, so they are not offered here.
    const disabled = new Set(settings?.disabledTuiAgents ?? [])
    const agents = response.result.agents
      .filter((id) => !disabled.has(id))
      .map((id) => ({
        id,
        name: TUI_AGENT_DISPLAY_NAMES[id] ?? id,
        default: settings?.defaultTuiAgent === id,
        // A newer host may report an agent this CLI cannot classify.
        capabilities: isTuiAgent(id) ? agentCapabilities(id) : undefined
      }))
      .filter((agent) => !supports || agent.capabilities?.[supports])
    printResult<InstalledAgentsResult>({ ...response, result: { agents } }, json, (result) =>
      formatInstalled(result, supports)
    )
  }
}

export function readInstalledAgents(client: RuntimeClient, worktree?: RuntimeWorktreeRecord) {
  return client.call<{ agents: TuiAgent[]; settings: AgentLaunchSettings | null }>(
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

function formatInstalled({ agents }: InstalledAgentsResult, supports?: 'bot' | 'chat'): string {
  if (agents.length === 0) {
    return supports
      ? `No enabled agents on this host support ${supports === 'bot' ? 'bots' : 'native chat'}.`
      : 'No enabled agent CLIs found on this host.'
  }
  return agents
    .map((agent) => {
      const surface = agent.capabilities?.chat === false ? ' (terminal only)' : ''
      return `${agent.id.padEnd(20)} ${agent.name}${agent.default ? ' (default)' : ''}${surface}`
    })
    .join('\n')
}
