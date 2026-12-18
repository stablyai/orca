import type { TuiAgent } from './tui-agent'
import { skipsLinuxOrcaCliRename } from '../../cli/orca-cli-command-name'
import { resolveTuiAgentConfig, TUI_AGENT_CONFIG_SOURCE } from './tui-agent-config-source'
import type { TuiAgentConfig } from './tui-agent-config-types'

export const TUI_AGENT_CONFIG: Record<TuiAgent, TuiAgentConfig> = Object.fromEntries(
  Object.entries(TUI_AGENT_CONFIG_SOURCE).map(([agent, source]) => [
    agent,
    resolveTuiAgentConfig(source)
  ])
) as Record<TuiAgent, TuiAgentConfig>

export const isTuiAgent = (value: unknown): value is TuiAgent =>
  typeof value === 'string' && Object.hasOwn(TUI_AGENT_CONFIG, value)

export function agentSuppressesOscColorQueryReplies(agent: unknown): boolean {
  return isTuiAgent(agent) && TUI_AGENT_CONFIG[agent].suppressOscColorQueryReplies === true
}

export function getTuiAgentDetectCommands(config: TuiAgentConfig): string[] {
  return [config.detectCmd, ...(config.detectCmdAliases ?? [])]
}

export function getTuiAgentLaunchCommand(
  config: TuiAgentConfig,
  platform: NodeJS.Platform,
  opts?: { isRemote?: boolean }
): string {
  if (platform === 'linux' && skipsLinuxOrcaCliRename(opts?.isRemote)) {
    return config.launchCmd
  }
  return config.launchCmdByPlatform?.[platform] ?? config.launchCmd
}
