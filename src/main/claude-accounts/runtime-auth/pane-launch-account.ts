import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'
import { CUSTOM_CLI_AGENT_ID_ENV } from '#shared/agent-launch/custom-cli-agents'
import { readUserClaudeConfigDirAsSet } from '../profiles/claude-profile-paths'
import { applyClaudeLaunchPreparation } from './environment'
import type { ClaudeRuntimeAuthPreparation } from './runtime-auth-types'

/** The pane chose its own CLAUDE_CONFIG_DIR, which outranks the selected account. */
export function paneOverridesClaudeAccount(paneEnv: Record<string, string>): boolean {
  const own = readUserClaudeConfigDirAsSet(paneEnv)
  const trimmed = (dir: string | undefined) => dir?.replace(/[\\/]+$/, '')
  return own !== undefined && trimmed(own) !== trimmed(paneEnv[CLAUDE_USER_CONFIG_DIR_ENV])
}

/** A custom CLI agent's own CLAUDE_CONFIG_DIR is the profile the user picked in the launch menu. */
export function customCliNamesClaudeFolder(paneEnv: Record<string, string> | undefined): boolean {
  return Boolean(paneEnv?.[CUSTOM_CLI_AGENT_ID_ENV]) && paneOverridesClaudeAccount(paneEnv ?? {})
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
