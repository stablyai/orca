import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentLaunchSettings } from '#shared/agent-launch/choices/agent-launch-settings'
import { isNativeChatAgent } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { isBuiltInBotAgent } from '#shared/bots/core/bot-agents'
import type { ShownWorktree } from '#shared/rpc-contract/workspaces/worktree-rpc-results'
import type { InstalledCustomCliAgent } from '#shared/rpc-contract/preflight/preflight-rpc-results'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'

export function agentCapabilities(id: TuiAgent) {
  const chat = isNativeChatAgent(id)
  const modelSelection = Boolean(
    getAgentSessionOptionLaunchCatalog(id)?.supportsWorkerLaunchPreferences
  )
  const bot = isBuiltInBotAgent(id)
  return { chat, bot, modelSelection, modelListing: chat && modelSelection }
}

type InstalledAgent = {
  id: string
  custom?: true
  acp?: true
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
    const builtInAgents: InstalledAgent[] = response.result.agents
      .filter((id) => !disabled.has(id))
      .map((id) => ({
        id,
        name: TUI_AGENT_DISPLAY_NAMES[id] ?? id,
        default: settings?.defaultTuiAgent === id,
        // A newer host may report an agent this CLI cannot classify.
        capabilities: isTuiAgent(id) ? agentCapabilities(id) : undefined
      }))
    const seen = new Set(builtInAgents.map((agent) => agent.id))
    const customCliAgents: InstalledAgent[] = (response.result.customCliAgents ?? [])
      .filter((entry: InstalledCustomCliAgent) => !seen.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        default: false,
        custom: true as const,
        capabilities: { chat: false, bot: false, modelSelection: false, modelListing: false }
      }))
    const terminalAgents = [...builtInAgents, ...customCliAgents]
    const terminalIds = new Set(terminalAgents.map((agent) => agent.id))
    const customAcpAgents: InstalledAgent[] = (response.result.customAcpAgents ?? [])
      .filter((entry) => !terminalIds.has(entry.id))
      .map(({ id, name }) => ({
        id,
        name,
        default: false,
        custom: true,
        acp: true,
        capabilities: { chat: true, bot: true, modelSelection: true, modelListing: false }
      }))
    const agents = [...terminalAgents, ...customAcpAgents].filter(
      (agent) => !supports || agent.capabilities?.[supports]
    )
    printResult<InstalledAgentsResult>({ ...response, result: { agents } }, json, (result) =>
      formatInstalled(result, supports)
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
        customAcpAgents: undefined,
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

function formatInstalled({ agents }: InstalledAgentsResult, supports?: 'bot' | 'chat'): string {
  if (agents.length === 0) {
    return supports
      ? `No enabled agents on this host support ${supports === 'bot' ? 'bots' : 'native chat'}.`
      : 'No enabled agent CLIs found on this host.'
  }
  return agents
    .map((agent) => {
      const custom = agent.acp ? ' (custom ACP)' : ' (custom CLI)'
      const suffix = agent.default ? ' (default)' : agent.custom ? custom : ''
      const terminalOnly = !agent.custom && agent.capabilities?.chat === false
      return `${agent.id.padEnd(20)} ${agent.name}${suffix}${terminalOnly ? ' (terminal only)' : ''}`
    })
    .join('\n')
}
