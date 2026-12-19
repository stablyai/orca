import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../agent-accounts/claude/claude-profile-routing'
import {
  isValidEnvironmentVariableName,
  overlayEnvironmentVariables
} from '../../shell/launch/environment-overlay'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  agentPermissionHostPlatform,
  permissionEnvNameMatches
} from '../permissions/agent-permission-env'
import { YOLO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ENV } from '../permissions/tui-agent-permissions'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

/** Env names the host account layer owns per agent (the `AGENT_LAUNCH_ACCOUNT_ENV_KEYS` partition,
 *  plus spawn-pinned markers): on an account switch the selected account's pin governs, never a
 *  configured or recorded value. Antigravity selection happens at spawn, so it owns none. Claude
 *  panes on their own folder never reach a managed move, so ordinary restores keep custom folders. */
const ACCOUNT_HOME_ENV: Partial<Record<TuiAgent, readonly string[]>> = {
  codex: ['CODEX_HOME', 'ORCA_CODEX_HOME'],
  claude: [
    'CLAUDE_CONFIG_DIR',
    CLAUDE_INJECTED_CONFIG_DIR_ENV,
    CLAUDE_PROFILE_POINTER_ENV,
    CLAUDE_USER_CONFIG_DIR_ENV
  ]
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

/** First sorted spelling wins, matching the alias a Windows child selects from its env block. */
function dedupeWindowsEnvNames(env: Record<string, string>): Record<string, string> {
  const winnerByUpper = new Map<string, string>()
  for (const key of Object.keys(env).sort()) {
    const upper = key.toUpperCase()
    if (!winnerByUpper.has(upper)) {
      winnerByUpper.set(upper, key)
    }
  }
  const entries = Object.entries(env).filter(
    ([key]) => winnerByUpper.get(key.toUpperCase()) === key
  )
  return entries.length === Object.keys(env).length ? env : Object.fromEntries(entries)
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
  const accountHomeNames = accountRestart ? (ACCOUNT_HOME_ENV[agent] ?? []) : []
  const entries = Object.entries(configured).filter(
    ([name]) =>
      isValidEnvironmentVariableName(name) &&
      !permissionNames.some((permissionName) => envNameBlocked(name, permissionName, platform)) &&
      !accountHomeNames.some((accountHome) => envNameBlocked(name, accountHome, platform))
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
  const accountHomeNames = options?.accountRestart ? (ACCOUNT_HOME_ENV[agent] ?? []) : []
  let baseEnv = recipe.agentEnv
  if (
    accountHomeNames.length > 0 &&
    Object.keys(baseEnv).some((name) =>
      accountHomeNames.some((accountHome) => envNameBlocked(name, accountHome, platform))
    )
  ) {
    baseEnv = Object.fromEntries(
      Object.entries(baseEnv).filter(
        ([name]) =>
          !accountHomeNames.some((accountHome) => envNameBlocked(name, accountHome, platform))
      )
    )
  }
  if (platform === 'win32') {
    baseEnv = dedupeWindowsEnvNames(baseEnv)
  }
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
