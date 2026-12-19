import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import { overlayEnvironmentVariables } from '../../shell/launch/environment-overlay'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  agentPermissionHostPlatform,
  permissionEnvNameMatches
} from '../permissions/agent-permission-env'
import { YOLO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ENV } from '../permissions/tui-agent-permissions'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

const ACCOUNT_HOME_ENV: Partial<Record<TuiAgent, string>> = {
  codex: 'CODEX_HOME'
}

/** The settings slice a restore reads: the user's env for each agent, as Settings has it now. */
export type ResumeLaunchEnvSettings = {
  agentDefaultEnv?: Partial<Record<TuiAgent, Record<string, string>>> | null
}

export type ResumeLaunchRecipeOptions = {
  /** The execution host's platform; env names match case-insensitively only on Windows. */
  platform?: NodeJS.Platform | null
  /** An account switch: the selected account owns the agent's home variable, so a configured
   *  value must not outrank it the way ordinary restores let it. */
  accountRestart?: boolean
}

/** Today's env for the agent, minus its permission-bearing entries: a restore never takes a bypass
 *  it did not launch with (#38998). Runtime config such as a proxy is not a permission, so it applies. */
function configuredAgentEnv(
  agent: TuiAgent,
  settings: ResumeLaunchEnvSettings | null | undefined,
  platform: NodeJS.Platform | null | undefined,
  accountRestart: boolean
): Record<string, string> | null {
  const configured = settings?.agentDefaultEnv?.[agent]
  if (!configured) {
    return null
  }
  const permissionNames = Object.keys(YOLO_TUI_AGENT_ENV[agent] ?? {})
  const accountHome = accountRestart ? ACCOUNT_HOME_ENV[agent] : undefined
  const entries = Object.entries(configured).filter(
    ([name]) =>
      !permissionNames.some((permissionName) =>
        permissionEnvNameMatches(name, permissionName, platform)
      ) && !(accountHome && permissionEnvNameMatches(name, accountHome, platform))
  )
  return entries.length > 0 ? Object.fromEntries(entries) : null
}

/** Replay the recorded recipe, plus the user's current env for the agent; without a note, no settings
 *  Arguments, and only that env, with a reported bypass (#29898). */
export function resolveResumeLaunchRecipe(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata | null | undefined,
  settings?: ResumeLaunchEnvSettings | null,
  options?: ResumeLaunchRecipeOptions | null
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
  const platform = options?.platform ?? agentPermissionHostPlatform()
  const configured = configuredAgentEnv(agent, settings, platform, options?.accountRestart ?? false)
  if (!configured) {
    return recipe
  }
  // Why overlay on Windows: both spellings of one variable must not reach the child.
  const agentEnv =
    platform === 'win32'
      ? overlayEnvironmentVariables(recipe.agentEnv, configured, platform)
      : { ...recipe.agentEnv, ...configured }
  return { ...recipe, agentEnv }
}
