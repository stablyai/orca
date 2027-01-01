import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  isClaudeCopy,
  safeClaudeCopyEnv,
  absoluteClaudeFolder,
  claudeCopyAccountEnv
} from '../profiles/routing/claude-copy-account-env'
import { withClaudeProfileTerminalEnv } from '../profiles/routing/claude-profile-installed-router'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'
import { CUSTOM_CLI_AGENT_ID_ENV } from '#shared/agent-launch/custom-cli-agents'
import { expandCustomCliHomeEnv } from '../../pty/host-env/custom-cli-hook-env'
import { readUserClaudeConfigDirAsSet } from '../profiles/claude-profile-paths'
import type { ClaudeAccountSelectionTarget } from '../selection/runtime-selection'
import { applyClaudeLaunchPreparation } from './environment'
import type { ClaudeRuntimeAuthPreparation } from './runtime-auth-types'

/** The pane chose its own CLAUDE_CONFIG_DIR, which outranks the selected account. */
export function paneOverridesClaudeAccount(paneEnv: Record<string, string>): boolean {
  const own = readUserClaudeConfigDirAsSet(paneEnv)
  const trimmed = (dir: string | undefined) => dir?.replace(/[\\/]+$/, '')
  return own !== undefined && trimmed(own) !== trimmed(paneEnv[CLAUDE_USER_CONFIG_DIR_ENV])
}

/** A custom CLI agent's own CLAUDE_CONFIG_DIR is the profile the user picked in the launch menu. */
export function customCliNamesClaudeFolder(
  paneEnv: Record<string, string> | undefined,
  target: ClaudeAccountSelectionTarget
): boolean {
  if (!paneEnv?.[CUSTOM_CLI_AGENT_ID_ENV] || !paneOverridesClaudeAccount(paneEnv)) {
    return false
  }
  const isWsl = target.runtime === 'wsl'
  const childEnv = { ...paneEnv }
  expandCustomCliHomeEnv(childEnv, isWsl)
  // Claude would keep its login inside the project if the folder it receives were not absolute.
  const folder = readUserClaudeConfigDirAsSet(childEnv) ?? ''
  return absoluteClaudeFolder(folder, isWsl)
}

/** What a pane's env must change for a direct Claude start to match the pane's `claude` function. */
export function claudePaneAccountEnv(
  paneEnv: Record<string, string>,
  preparation: ClaudeRuntimeAuthPreparation
): { env: Record<string, string>; envToDelete: string[] } {
  const env = { ...preparation.envPatch }
  const envToDelete = applyClaudeLaunchPreparation({ ...paneEnv }, preparation)
  if (env.CLAUDE_CONFIG_DIR) {
    return { env, envToDelete }
  }
  const own = paneEnv.CLAUDE_CONFIG_DIR && paneEnv[CLAUDE_USER_CONFIG_DIR_ENV]
  return own
    ? {
        env: { ...env, CLAUDE_CONFIG_DIR: own },
        envToDelete: [...envToDelete, CLAUDE_INJECTED_CONFIG_DIR_ENV]
      }
    : {
        env,
        envToDelete: [...envToDelete, 'CLAUDE_CONFIG_DIR', CLAUDE_INJECTED_CONFIG_DIR_ENV]
      }
}

export async function prepareClaudeTerminalAccount(
  args: { env?: Record<string, string>; launchConfig?: SleepingAgentLaunchConfig },
  target: ClaudeAccountSelectionTarget,
  prepare?: (target: ClaudeAccountSelectionTarget) => Promise<ClaudeRuntimeAuthPreparation>
): Promise<ClaudeRuntimeAuthPreparation | null> {
  const config = args.launchConfig
  if (config && isClaudeCopy(config.agentCopy)) {
    const own = claudeCopyAccountEnv(config.agentEnv, args.env, target.runtime === 'wsl')
    if (own) {
      args.env = own
      return null
    }
    if (args.env) {
      args.env = safeClaudeCopyEnv(args.env, target.runtime === 'wsl')
    }
  } else if (customCliNamesClaudeFolder(args.env, target)) {
    return null
  }
  args.env = withClaudeProfileTerminalEnv(args.env, target)
  return prepare ? await prepare(target) : null
}
