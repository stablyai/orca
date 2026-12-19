import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { YOLO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ENV } from '../permissions/tui-agent-permissions'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

/** The settings slice a restore reads: the user's env for each agent, as Settings has it now. */
export type ResumeLaunchEnvSettings = {
  agentDefaultEnv?: Partial<Record<TuiAgent, Record<string, string>>> | null
}

/** Today's env for the agent, minus its permission-bearing entries: a restore never takes a bypass
 *  it did not launch with (#38998). Runtime config such as a proxy is not a permission, so it applies. */
function configuredAgentEnv(
  agent: TuiAgent,
  settings: ResumeLaunchEnvSettings | null | undefined
): Record<string, string> | null {
  const configured = settings?.agentDefaultEnv?.[agent]
  if (!configured) {
    return null
  }
  const permissionEnv = YOLO_TUI_AGENT_ENV[agent] ?? {}
  const entries = Object.entries(configured).filter(([name]) => !(name in permissionEnv))
  return entries.length > 0 ? Object.fromEntries(entries) : null
}

/** Replay the recorded recipe, plus the user's current env for the agent; without a note, no settings
 *  Arguments, and only that env, with a reported bypass (#29898). */
export function resolveResumeLaunchRecipe(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata | null | undefined,
  settings?: ResumeLaunchEnvSettings | null
): SleepingAgentLaunchConfig {
  const recipe: SleepingAgentLaunchConfig = launchConfig
    ? {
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
    : {
        // Why Claude only: its hooks are the ones that report a root agent's permission mode.
        agentArgs:
          agent === 'claude' && providerSession?.permissionMode === 'bypassPermissions'
            ? CLAUDE_BYPASS_ARGS
            : '',
        agentEnv: {}
      }
  const configured = configuredAgentEnv(agent, settings)
  return configured ? { ...recipe, agentEnv: { ...recipe.agentEnv, ...configured } } : recipe
}
