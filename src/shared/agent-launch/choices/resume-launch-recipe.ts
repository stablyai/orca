import { isAccountOnlyLaunchConfig } from '../../agent-session/lifecycle/resume/agent-resume-record-from-status'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import { findAgentCopy, type AgentCopySettings } from '../catalog/agent-copies'
import type { TuiAgent } from '../catalog/tui-agent'
import { YOLO_TUI_AGENT_ARGS } from '../permissions/tui-agent-permissions'
import type { AgentLaunchProfileSettings } from './tui-agent-launch-defaults'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

export class UnknownResumeCopyError extends Error {}

type ConfiguredAgentEnv =
  | (Pick<AgentLaunchProfileSettings, 'agentDefaultEnv'> & Pick<AgentCopySettings, 'agentCopies'>)
  | null
  | undefined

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
  const { agentCopy } = launchConfig
  // Only the execution host knows its copies. A paired client passes null.
  if (
    agentCopy !== undefined &&
    settings !== null &&
    findAgentCopy(settings, agentCopy)?.agent !== agent
  ) {
    throw new UnknownResumeCopyError(`Unknown agent copy "${agentCopy}"`)
  }
  return {
    ...(agentCopy ? { agentCopy } : {}),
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
