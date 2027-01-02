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
import type { AgentStatusHarness } from '../../../agent-status/contracts/agent-status-types'
import type { SleepingAgentLaunchConfig } from './sleeping-agent-launch-config'

/** A row's harness says what its session runs; the preset in Settings may have changed since it started. */
function customClaudeAgentId(
  agentType: string | undefined,
  harness: AgentStatusHarness | undefined
): string | undefined {
  return agentType &&
    agentType !== 'claude' &&
    (harness === 'claude' || getCustomCliAgentConfig(agentType)?.hookPreset === 'claude-hooks')
    ? agentType
    : undefined
}

/** The agent that owns a status's conversation, as saved records name it; a custom agent on Claude's hooks runs Claude. */
export function conversationAgentOf<T extends string | undefined>(
  agentType: T,
  harness?: AgentStatusHarness
): T | 'claude' {
  return customClaudeAgentId(agentType, harness) ? 'claude' : agentType
}

/** The agent whose resume flags a status's conversation takes. */
export function resumableAgentOf(
  agentType: string | undefined,
  harness?: AgentStatusHarness
): ResumableTuiAgent | null {
  const agent = conversationAgentOf(agentType, harness)
  return isResumableTuiAgent(agent) ? agent : null
}

/** The custom agent a launch belongs to. */
export function customAgentIdOfLaunch(
  launchConfig: Pick<SleepingAgentLaunchConfig, 'agentEnv'> | null | undefined
): string | undefined {
  return launchConfig?.agentEnv[CUSTOM_CLI_AGENT_ID_ENV]
}

/** Whether a custom agent, as it was started or as a restart would start it, may use a login of its own
 *  instead of the selected Claude account. */
export function customAgentKeepsOwnClaudeLogin(
  launchConfig: Pick<SleepingAgentLaunchConfig, 'agentEnv'> | null | undefined,
  harness?: AgentStatusHarness
): boolean {
  const id = customAgentIdOfLaunch(launchConfig)
  if (!id) {
    return false
  }
  const config = getCustomCliAgentConfig(id)
  return (
    envNamesOwnClaudeLogin(launchConfig?.agentEnv) ||
    (config !== null &&
      // Only Claude's hooks report a harness, so the agent started with them whatever Settings say now.
      configKeepsOwnClaudeLogin(harness ? { ...config, hookPreset: 'claude-hooks' } : config))
  )
}

/** What a saved record keeps of a launch. A custom agent's is only its id and whether it had its own
 *  login: its resume reads the rest from Settings, so no copy of its environment (which may hold
 *  tokens) is saved. */
export function savedLaunchConfigOf(
  agentType: string | undefined,
  launchConfig: SleepingAgentLaunchConfig | undefined,
  harness?: AgentStatusHarness
): SleepingAgentLaunchConfig | undefined {
  const id = customClaudeAgentId(agentType, harness) ?? customAgentIdOfLaunch(launchConfig)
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
  agentType: string | undefined,
  harness?: AgentStatusHarness
): SleepingAgentLaunchConfig | undefined {
  return customAgentIdOfLaunch(launchConfig)
    ? launchConfig
    : savedLaunchConfigOf(agentType, launchConfig, harness)
}

/** A recorded launch for a fresh start. A custom agent's saved record keeps only its id, so its command, arguments
 *  and env come from that agent's settings on the launch host; null once the host has none, rather than plain Claude. */
export function resolveRecordedFreshLaunch(
  recorded: SleepingAgentLaunchConfig,
  shell: AgentStartupShell,
  customCliAgents?: readonly CustomCliAgentConfig[]
): SleepingAgentLaunchConfig | null {
  const id = customAgentIdOfLaunch(recorded)
  if (!id || recorded.agentCommand?.trim()) {
    return recorded
  }
  const config = customCliAgents
    ? customCliAgents.find((entry) => entry.id === id)
    : getCustomCliAgentConfig(id)
  if (!config) {
    return null
  }
  const configured = buildCustomCliLaunchConfig(config, shell)
  return { ...recorded, ...configured, agentEnv: { ...recorded.agentEnv, ...configured.agentEnv } }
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
