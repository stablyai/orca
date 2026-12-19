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

/** Whether `name` is the same variable as a permission/account-home name on this host. Windows
 *  upcasing folds some non-ASCII names (ſ -> S) onto the canonical spelling, so the comparison
 *  must fold the same way `overlayEnvironmentVariables` will. */
function envNameBlocked(
  name: string,
  target: string,
  platform: NodeJS.Platform | null | undefined
): boolean {
  if (permissionEnvNameMatches(name, target, platform)) {
    return true
  }
  return (
    platform === 'win32' && name.toUpperCase().toLowerCase() === target.toUpperCase().toLowerCase()
  )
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
      !permissionNames.some((permissionName) => envNameBlocked(name, permissionName, platform)) &&
      !(accountHome && envNameBlocked(name, accountHome, platform))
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
  // Why strip the recorded home on a switch: it names the previous account, and a differently
  // cased alias would survive alongside the selected account's pinned variable.
  const accountHome = options?.accountRestart ? ACCOUNT_HOME_ENV[agent] : undefined
  const baseEnv =
    accountHome &&
    Object.keys(recipe.agentEnv).some((name) => envNameBlocked(name, accountHome, platform))
      ? Object.fromEntries(
          Object.entries(recipe.agentEnv).filter(
            ([name]) => !envNameBlocked(name, accountHome, platform)
          )
        )
      : recipe.agentEnv
  if (!configured) {
    return baseEnv === recipe.agentEnv ? recipe : { ...recipe, agentEnv: baseEnv }
  }
  // Why overlay on Windows: both spellings of one variable must not reach the child.
  const agentEnv =
    platform === 'win32'
      ? overlayEnvironmentVariables(baseEnv, configured, platform)
      : { ...baseEnv, ...configured }
  return { ...recipe, agentEnv }
}
