import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { AGENT_SESSION_FOLDER_ENV } from '../environment/agent-root-env'
import { YOLO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ENV } from '../permissions/tui-agent-permissions'
import type { AgentLaunchProfileSettings } from './tui-agent-launch-defaults'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

type ConfiguredAgentEnv = Pick<AgentLaunchProfileSettings, 'agentDefaultEnv'> | null | undefined

function configuredEnvForUnrecordedResume(
  agent: TuiAgent,
  settings: ConfiguredAgentEnv
): Record<string, string> {
  // Compared in any case, as Windows does: the agent's host is not always this one.
  const omittedNames = new Set(
    [...Object.keys(YOLO_TUI_AGENT_ENV[agent] ?? {}), ...AGENT_SESSION_FOLDER_ENV].map((name) =>
      name.toLowerCase()
    )
  )
  return Object.fromEntries(
    Object.entries(settings?.agentDefaultEnv?.[agent] ?? {}).filter(
      ([name]) => !omittedNames.has(name.toLowerCase())
    )
  )
}

/**
 * Replay the recorded recipe; without one, the user's variables but no Arguments, and only a reported bypass (#29898).
 * Variables that choose a permission or a session folder are left out: the session may have run in another folder.
 */
export function resolveResumeLaunchRecipe(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata | null | undefined,
  settings: ConfiguredAgentEnv
): SleepingAgentLaunchConfig {
  if (!launchConfig) {
    // Why Claude only: its hooks are the ones that report a root agent's permission mode.
    const bypass = agent === 'claude' && providerSession?.permissionMode === 'bypassPermissions'
    return {
      agentArgs: bypass ? CLAUDE_BYPASS_ARGS : '',
      agentEnv: configuredEnvForUnrecordedResume(agent, settings)
    }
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
