import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { managedAgentPolicy } from '../../orca-profiles/managed-device-policy'
import {
  deviceAllowsAgent,
  deviceAllowsMode,
  requestedPermissionMode
} from '../../orca-profiles/managed-agent-launch'
import { YOLO_TUI_AGENT_ARGS } from '../permissions/tui-agent-permissions'
import { agentPermissionArgs } from '../permissions/tui-agent-permission-choice'

// Persist only a canonical permission recipe, never a replayable user command.
export function managedTerminalRecipe(
  args: {
    agent: TuiAgent
    cmdOverrides: Partial<Record<TuiAgent, string>>
    agentArgs?: string | null
    isRemote?: boolean
    sessionOptions?: Record<string, unknown>
  },
  applied: unknown
) {
  if (!managedAgentPolicy) {
    return undefined
  }
  const { agent } = args
  const mode = requestedPermissionMode(args.sessionOptions)
  if (
    args.cmdOverrides[agent] ||
    args.agentArgs?.trim() ||
    args.isRemote ||
    !deviceAllowsAgent(agent) ||
    !deviceAllowsMode(mode) ||
    applied !== mode
  ) {
    return {
      ok: false as const,
      error: 'Device policy requires a permitted agent and mode without launch overrides.'
    }
  }
  const agentArgs = agentPermissionArgs(agent, mode)
  return { agentCommand: `${agent} ${agentArgs}`, agentArgs }
}

export function recordedTerminalMode(
  agent: TuiAgent,
  config:
    | {
        agentCommand?: string | null
        agentArgs?: string | null
        agentEnv?: Record<string, string> | null
        ompResumeFilePath?: string | null
      }
    | undefined
) {
  if (
    !config ||
    !deviceAllowsAgent(agent) ||
    config.ompResumeFilePath ||
    (config.agentEnv && Object.keys(config.agentEnv).length)
  ) {
    return undefined
  }
  return managedAgentPolicy?.allowedPermissionModes.find((mode) => {
    const args = agentPermissionArgs(agent, mode)
    return config.agentArgs === args && config.agentCommand === `${agent} ${args}`
  })
}

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

/** Replay the recorded recipe; without one, no settings Arguments/env, only a reported bypass (#29898). */
export function resolveResumeLaunchRecipe(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata | null | undefined
): SleepingAgentLaunchConfig {
  if (!launchConfig) {
    // Why Claude only: its hooks are the ones that report a root agent's permission mode.
    const bypass = agent === 'claude' && providerSession?.permissionMode === 'bypassPermissions'
    return { agentArgs: bypass ? CLAUDE_BYPASS_ARGS : '', agentEnv: {} }
  }
  return {
    agentArgs: launchConfig.agentArgs,
    agentEnv: launchConfig.agentEnv,
    ...(launchConfig.agentCommand ? { agentCommand: launchConfig.agentCommand } : {}),
    ...(launchConfig.ompResumeFilePath
      ? { ompResumeFilePath: launchConfig.ompResumeFilePath }
      : {}),
    ...(launchConfig.forkParentSessionId
      ? { forkParentSessionId: launchConfig.forkParentSessionId }
      : {})
  }
}
