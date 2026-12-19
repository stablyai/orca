import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { YOLO_TUI_AGENT_ARGS } from '../permissions/tui-agent-permissions'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from './tui-agent-launch-defaults'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

/**
 * Replay the recorded recipe; without one, no settings Arguments/env, only a reported bypass (#29898).
 * Current-settings env is an overlay input, never a default: callers on the agent's own host pass
 * `launchSettings` so configured `agentDefaultEnv` (proxies) reaches restored sessions, with the
 * recorded entry winning so replay stays deterministic (#74184). Host-authority rebuilds omit it and
 * stay pinned to their recording.
 */
export function resolveResumeLaunchRecipe(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata | null | undefined,
  launchSettings?: {
    settings?: AgentLaunchProfileSettings | null
    platform?: NodeJS.Platform | null
  }
): SleepingAgentLaunchConfig {
  const currentEnv = launchSettings
    ? resolveTuiAgentLaunchEnv(agent, launchSettings.settings, launchSettings.platform)
    : undefined
  if (!launchConfig) {
    // Why Claude only: its hooks are the ones that report a root agent's permission mode.
    const bypass = agent === 'claude' && providerSession?.permissionMode === 'bypassPermissions'
    return { agentArgs: bypass ? CLAUDE_BYPASS_ARGS : '', agentEnv: currentEnv ?? {} }
  }
  return {
    agentArgs: launchConfig.agentArgs,
    agentEnv: currentEnv ? { ...currentEnv, ...launchConfig.agentEnv } : launchConfig.agentEnv,
    ...(launchConfig.agentCommand ? { agentCommand: launchConfig.agentCommand } : {}),
    ...(launchConfig.ompResumeFilePath
      ? { ompResumeFilePath: launchConfig.ompResumeFilePath }
      : {}),
    ...(launchConfig.forkParentSessionId
      ? { forkParentSessionId: launchConfig.forkParentSessionId }
      : {})
  }
}
