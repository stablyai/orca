import {
  buildCustomCliLaunchConfig,
  CUSTOM_CLI_AGENT_ID_ENV,
  type CustomCliAgentConfig
} from '../../../agent-launch/custom-cli-agents'
import type { AgentStartupShell } from '../../../agent-launch/startup/tui-agent-startup-shell'
import { getCustomCliAgentConfig } from '../../../agent-status/process/custom-cli-process-registry'
import { isResumableTuiAgent, type ResumableTuiAgent } from '../agent-session-resume'
import type { SleepingAgentLaunchConfig } from './sleeping-agent-launch-config'

function customClaudeAgent(agentType: unknown): CustomCliAgentConfig | null {
  const config = typeof agentType === 'string' ? getCustomCliAgentConfig(agentType) : null
  return config?.hookPreset === 'claude-hooks' ? config : null
}

/** The agent whose resume flags a status's conversation takes; a custom agent on Claude's hooks runs Claude. */
export function resumableAgentOf(agentType: unknown): ResumableTuiAgent | null {
  if (isResumableTuiAgent(agentType)) {
    return agentType
  }
  return customClaudeAgent(agentType) ? 'claude' : null
}

/** Marks a saved Claude conversation as a custom agent's, so its resume runs that agent's own command. */
export function customAgentResumeNote(agentType: unknown): SleepingAgentLaunchConfig | undefined {
  const config = customClaudeAgent(agentType)
  return config
    ? { agentArgs: '', agentEnv: { ...config.env, [CUSTOM_CLI_AGENT_ID_ENV]: config.id } }
    : undefined
}

/** The custom agent a launch belongs to; it follows its own settings, never the selected Claude account. */
export function customAgentIdOfLaunch(
  launchConfig: Pick<SleepingAgentLaunchConfig, 'agentEnv'> | null | undefined
): string | undefined {
  return launchConfig?.agentEnv[CUSTOM_CLI_AGENT_ID_ENV]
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
  const config =
    launch.customCliAgents?.find((entry) => entry.id === id) ?? getCustomCliAgentConfig(id)
  if (config) {
    return { ...launch, ...buildCustomCliLaunchConfig(config, shell) }
  }
  return launch.agentCommand?.trim() ? launch : null
}
