import { agentCopyBase } from '../../../agent-launch/catalog/agent-copy-id'
import {
  configKeepsOwnClaudeLogin,
  CUSTOM_CLAUDE_OWN_LOGIN_ENV,
  envNamesOwnClaudeLogin
} from '../../../agent-launch/custom-claude-own-login'
import {
  buildCustomCliLaunchConfig,
  CUSTOM_CLI_AGENT_ID_ENV,
  type CustomCliAgentConfig
} from '../../../agent-launch/custom-cli-agents'
import {
  withoutFullAccessArgs,
  withoutFullAccessCommand
} from '../../../agent-launch/permissions/agent-full-access-args'
import type { AgentStartupShell } from '../../../agent-launch/startup/tui-agent-startup-shell'
import { getCustomCliAgentConfig } from '../../../agent-status/process/custom-cli-process-registry'
import {
  isResumableTuiAgent,
  type AgentProviderSessionMetadata,
  type ResumableTuiAgent
} from '../agent-session-resume'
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

/** A copy or custom agent on its own login cannot follow the selected account. */
export function launchKeepsOwnClaudeLogin(
  launchConfig: Pick<SleepingAgentLaunchConfig, 'agentEnv' | 'agentCopy'> | null | undefined,
  platform: NodeJS.Platform,
  isWsl: boolean
): boolean {
  if (launchConfig?.agentCopy) {
    const base = agentCopyBase(launchConfig.agentCopy)
    if (base === 'claude' || base === 'claude-agent-teams') {
      return envNamesOwnClaudeLogin(launchConfig.agentEnv, { platform, isWsl })
    }
  }
  const id = customAgentIdOfLaunch(launchConfig)
  if (!id) {
    return false
  }
  const config = getCustomCliAgentConfig(id)
  return (
    envNamesOwnClaudeLogin(launchConfig?.agentEnv) ||
    (config !== null && configKeepsOwnClaudeLogin(config))
  )
}

/** What a saved record keeps of a launch. A custom agent's is only its id and whether it had its own
 *  login: its resume reads the rest from Settings, so no copy of its environment (which may hold
 *  tokens) is saved. */
export function savedLaunchConfigOf(
  agentType: string | undefined,
  launchConfig: SleepingAgentLaunchConfig | undefined
): SleepingAgentLaunchConfig | undefined {
  const id = customClaudeAgent(agentType)?.id ?? customAgentIdOfLaunch(launchConfig)
  if (!id) {
    return launchConfig
  }
  const ownLogin =
    customAgentIdOfLaunch(launchConfig) === id && envNamesOwnClaudeLogin(launchConfig?.agentEnv)
  return {
    agentArgs: '',
    agentEnv: {
      [CUSTOM_CLI_AGENT_ID_ENV]: id,
      ...(ownLogin && { [CUSTOM_CLAUDE_OWN_LOGIN_ENV]: '1' })
    }
  }
}

/** A pane's launch, named by its status row when the launch itself names no custom agent: a terminal
 *  that outlived the app may have neither its launch nor a saved record left. */
export function launchConfigNamedByStatus(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agentType: string | undefined
): SleepingAgentLaunchConfig | undefined {
  return customAgentIdOfLaunch(launchConfig)
    ? launchConfig
    : savedLaunchConfigOf(agentType, launchConfig)
}

type ResumeLaunch = {
  providerSession: AgentProviderSessionMetadata
  agentCommand?: string | null
  agentEnv?: Record<string, string> | null
  customCliAgents?: readonly CustomCliAgentConfig[]
}

/** Resumes a custom agent's conversation with its current Settings, minus the full-access flags it
 *  can see when the conversation last had permission prompts on; what a wrapper script passes on is
 *  its own. Null once the agent was removed and left no command: plain Claude could reopen the
 *  conversation on another login. */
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
    const configured = buildCustomCliLaunchConfig(config, shell)
    const mode = launch.providerSession.permissionMode
    return {
      ...launch,
      ...configured,
      ...(mode &&
        mode !== 'bypassPermissions' && {
          agentArgs: withoutFullAccessArgs('claude', configured.agentArgs, shell),
          agentCommand: withoutFullAccessCommand('claude', configured.agentCommand, shell)
        })
    }
  }
  return launch.agentCommand?.trim() ? launch : null
}
