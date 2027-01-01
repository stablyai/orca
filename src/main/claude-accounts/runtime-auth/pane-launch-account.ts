import { isAbsolute } from 'node:path'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  CLAUDE_PINNED_CONFIG_DIR_ENV,
  applyClaudeAccountPinEnv,
  encodeClaudeAccountPin
} from '#shared/agent-accounts/claude/claude-account-pin'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'
import { CUSTOM_CLI_AGENT_ID_ENV } from '#shared/agent-launch/custom-cli-agents'
import { expandCustomCliHomeEnv } from '../../pty/host-env/custom-cli-hook-env'
import { readUserClaudeConfigDirAsSet } from '../profiles/claude-profile-paths'
import type { ClaudeAccountSelectionTarget } from '../selection/runtime-selection'
import { applyClaudeLaunchPreparation } from './environment'
import type { ClaudeRuntimeAuthPreparation } from './runtime-auth-types'

/** The pane chose its own CLAUDE_CONFIG_DIR, which outranks the selected account. */
function paneOverridesClaudeAccount(paneEnv: Record<string, string>): boolean {
  const own = readUserClaudeConfigDirAsSet(paneEnv)
  const trimmed = (dir: string | undefined) => dir?.replace(/[\\/]+$/, '')
  return own !== undefined && trimmed(own) !== trimmed(paneEnv[CLAUDE_USER_CONFIG_DIR_ENV])
}

/** Whether a running pane's Claude leaves the selected account aside: a pane moved to System default
 *  has no pointer. */
export function paneSkipsSelectedClaudeAccount(paneEnv: Record<string, string>): boolean {
  return !paneEnv[CLAUDE_PROFILE_POINTER_ENV] || paneOverridesClaudeAccount(paneEnv)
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
  return isWsl ? folder.startsWith('/') : isAbsolute(folder)
}

/** The env changes that keep a direct Claude start in the folder the pane was moved to. */
export function pinnedClaudePaneAccountEnv(
  paneEnv: Record<string, string>
): { env: Record<string, string>; envToDelete: string[] } | null {
  const configDir = paneEnv[CLAUDE_PINNED_CONFIG_DIR_ENV]
  if (!configDir) {
    return null
  }
  const pin = encodeClaudeAccountPin({ kind: 'config-dir', configDir })
  const { envToDelete } = applyClaudeAccountPinEnv(
    { ...paneEnv, [CLAUDE_ACCOUNT_PIN_ENV]: pin },
    true
  )
  return { env: { CLAUDE_CONFIG_DIR: configDir }, envToDelete }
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
