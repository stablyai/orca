import { isAccountOnlyLaunchConfig } from '../../agent-session/lifecycle/resume/agent-resume-record-from-status'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { YOLO_TUI_AGENT_ARGS } from '../permissions/tui-agent-permissions'
import type { AgentLaunchProfileSettings } from './tui-agent-launch-defaults'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

type ConfiguredAgentEnv = Pick<AgentLaunchProfileSettings, 'agentDefaultEnv'> | null | undefined

// Any case, as on Windows: the agent's host is not always this one, and POSIX tools ignore other spellings.
const CONNECTION_ENV_NAME =
  /_PROXY$|^(?:NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE)$/i

function configuredConnectionEnv(
  agent: TuiAgent,
  settings: ConfiguredAgentEnv
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(settings?.agentDefaultEnv?.[agent] ?? {}).filter(([name]) =>
      CONNECTION_ENV_NAME.test(name)
    )
  )
}

/**
 * Replay the recorded recipe; without one, no settings Arguments, only a reported bypass (#29898).
 * Of the settings env only connection variables pass: any other name could widen permissions or move the session store.
 */
export function resolveResumeLaunchRecipe(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata | null | undefined,
  settings: ConfiguredAgentEnv
): SleepingAgentLaunchConfig {
  if (!launchConfig || isAccountOnlyLaunchConfig(launchConfig)) {
    // Why Claude only: its hooks are the ones that report a root agent's permission mode.
    const bypass = agent === 'claude' && providerSession?.permissionMode === 'bypassPermissions'
    return {
      agentArgs: bypass ? CLAUDE_BYPASS_ARGS : '',
      agentEnv: { ...configuredConnectionEnv(agent, settings), ...launchConfig?.agentEnv }
    }
  }
  return {
    agentArgs: launchConfig.agentArgs,
    agentEnv: launchConfig.agentEnv,
    ...(launchConfig.agentCommand ? { agentCommand: launchConfig.agentCommand } : {}),
    ...(launchConfig.ompResumeFilePath
      ? { ompResumeFilePath: launchConfig.ompResumeFilePath }
      : {}),
    ...(launchConfig.launchModelArgs &&
    launchConfig.launchModelCommand &&
    launchConfig.launchModelAgentArgs
      ? {
          launchModelArgs: launchConfig.launchModelArgs,
          launchModelCommand: launchConfig.launchModelCommand,
          launchModelAgentArgs: launchConfig.launchModelAgentArgs
        }
      : {}),
    ...(launchConfig.forkParentSessionId
      ? { forkParentSessionId: launchConfig.forkParentSessionId }
      : {})
  }
}
