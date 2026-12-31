import { claudeCustomHeadersCarryCredential } from '../../../agent-accounts/claude/claude-custom-headers'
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

const OWN_CLAUDE_LOGIN_ENV = [
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  // System default runs on it, but a saved account's launch drops it, so a move would change the login.
  'CLAUDE_CODE_OAUTH_TOKEN'
]
const OTHER_CLAUDE_PROVIDER_ENV = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD'
]

const CLAUDE_EXECUTABLE_RE = /(?:^|[\\/])claude(?:\.(?:exe|cmd|bat|ps1))?$/i

/** Whether a custom agent may use a login of its own instead of the selected Claude account. */
export function customAgentKeepsOwnClaudeLogin(
  launchConfig: Pick<SleepingAgentLaunchConfig, 'agentCommand' | 'agentEnv'> | null | undefined
): boolean {
  const id = customAgentIdOfLaunch(launchConfig)
  if (!id) {
    return false
  }
  const config = getCustomCliAgentConfig(id)
  // A wrapper script or a settings file may sign in on its own, which Settings can't show.
  if (
    config?.hookPreset === 'claude-hooks' &&
    (!CLAUDE_EXECUTABLE_RE.test(config.command.trim()) ||
      config.args.some((arg) => arg === '--settings' || arg.startsWith('--settings=')))
  ) {
    return true
  }
  // A saved record keeps only the id, so Settings has the rest.
  const env = launchConfig?.agentCommand ? launchConfig.agentEnv : config?.env
  return (
    // Even an empty value selects another credential store.
    env?.CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined ||
    claudeCustomHeadersCarryCredential(env?.ANTHROPIC_CUSTOM_HEADERS) ||
    OWN_CLAUDE_LOGIN_ENV.some((name) => env?.[name]?.trim()) ||
    OTHER_CLAUDE_PROVIDER_ENV.some((name) => /^(?:1|true|yes|on)$/i.test(env?.[name]?.trim() ?? ''))
  )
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
