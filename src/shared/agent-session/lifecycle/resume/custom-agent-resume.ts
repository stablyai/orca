import {
  buildCustomCliLaunchConfig,
  CUSTOM_CLI_AGENT_ID_ENV,
  type CustomCliAgentConfig
} from '../../../agent-launch/custom-cli-agents'
import type { AgentStartupShell } from '../../../agent-launch/startup/tui-agent-startup-shell'
import { getCustomCliAgentConfig } from '../../../agent-status/process/custom-cli-process-registry'
import { isResumableTuiAgent, type ResumableTuiAgent } from '../agent-session-resume'
import type { SleepingAgentLaunchConfig } from './sleeping-agent-launch-config'

function customClaudeAgent(agentType: string | undefined): CustomCliAgentConfig | null {
  const config = agentType ? getCustomCliAgentConfig(agentType) : null
  return config?.hookPreset === 'claude-hooks' ? config : null
}

/** The agent that owns a status's conversation, as saved records name it; a custom agent on Claude's hooks runs Claude. */
export function conversationAgentOf<T extends string | undefined>(agentType: T): T | 'claude' {
  return customClaudeAgent(agentType) ? 'claude' : agentType
}

/** The agent whose resume flags a status's conversation takes. */
export function resumableAgentOf(agentType: string | undefined): ResumableTuiAgent | null {
  const agent = conversationAgentOf(agentType)
  return isResumableTuiAgent(agent) ? agent : null
}

/** The custom agent a launch belongs to. */
export function customAgentIdOfLaunch(
  launchConfig: Pick<SleepingAgentLaunchConfig, 'agentEnv'> | null | undefined
): string | undefined {
  return launchConfig?.agentEnv[CUSTOM_CLI_AGENT_ID_ENV]
}

/** Only a custom agent with its own Claude folder ignores the selected Claude account. */
export function customAgentKeepsOwnClaudeFolder(
  launchConfig: Pick<SleepingAgentLaunchConfig, 'agentCommand' | 'agentEnv'> | null | undefined
): boolean {
  const id = customAgentIdOfLaunch(launchConfig)
  if (!id) {
    return false
  }
  // A saved record keeps only the id, so Settings has the rest.
  const env = launchConfig?.agentCommand ? launchConfig.agentEnv : getCustomCliAgentConfig(id)?.env
  return Boolean(env?.CLAUDE_CONFIG_DIR?.trim())
}

/** What a saved record keeps of a launch. A custom agent's is only its id: its resume reads the rest
 *  from Settings, so no copy of its environment (which may hold tokens) is saved. */
export function savedLaunchConfigOf(
  agentType: string | undefined,
  launchConfig: SleepingAgentLaunchConfig | undefined
): SleepingAgentLaunchConfig | undefined {
  const id = customClaudeAgent(agentType)?.id ?? customAgentIdOfLaunch(launchConfig)
  return id ? { agentArgs: '', agentEnv: { [CUSTOM_CLI_AGENT_ID_ENV]: id } } : launchConfig
}

type ResumeLaunch = {
  agentCommand?: string | null
  agentEnv?: Record<string, string> | null
  customCliAgents?: readonly CustomCliAgentConfig[]
}

/** Resumes a custom agent's conversation with its current Settings. Null once it was removed and left no
 *  command: plain Claude could reopen the conversation on another login. */
export function withCustomAgentLaunch<T extends ResumeLaunch>(
  launch: T,
  shell: AgentStartupShell
): T | null {
  const id = launch.agentEnv?.[CUSTOM_CLI_AGENT_ID_ENV]
  if (!id) {
    return launch
  }
  // A launch host's own list decides alone: this desktop's agent of the same id may use another login.
  const config = launch.customCliAgents
    ? launch.customCliAgents.find((entry) => entry.id === id)
    : getCustomCliAgentConfig(id)
  if (config) {
    return { ...launch, ...buildCustomCliLaunchConfig(config, shell) }
  }
  return launch.agentCommand?.trim() ? launch : null
}
