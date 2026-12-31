import {
  CUSTOM_CLI_AGENT_ID_ENV,
  type CustomCliAgentConfig
} from '../../../agent-launch/custom-cli-agents'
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
