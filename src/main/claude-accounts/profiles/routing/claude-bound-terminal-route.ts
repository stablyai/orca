import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import { installedClaudeAccountBinding } from '../../selection/claude-workspace-account-binding'
import type { ClaudeAccountSelectionTarget } from '../../selection/runtime-selection'
import { getClaudeProfileRouter } from './claude-profile-installed-router'

/** A terminal in a project bound to a Claude account: its environment and, for a direct `claude`
 *  launch, the auth preparation that replaces the selection's. */
export type ClaudeBoundTerminalRoute = {
  envPatch: ClaudeEnvPatch
  preparation: ClaudeRuntimeAuthPreparation
  /** Settles when the account's folder is set up; a direct claude launch must wait for it, since
   *  a refused setup can leave the account on shared history. */
  ready: Promise<void>
}

/** Null leaves the terminal on the selection: no binding, no router, or a WSL lane, which a host
 *  account folder cannot serve. Never checks the login: a signed-out account must not stop a
 *  terminal opening, and Claude asks to sign in there instead of running another account. */
export function claudeBoundTerminalRoute(
  worktreeId: string | undefined,
  target: ClaudeAccountSelectionTarget | undefined
): ClaudeBoundTerminalRoute | null {
  const binding = installedClaudeAccountBinding(worktreeId)
  const router = getClaudeProfileRouter()
  if (!binding || !router || target?.runtime === 'wsl') {
    return null
  }
  const home = router.accountHome(binding.accountId)
  const ready = router.prepareAccount(binding.accountId).then(() => undefined)
  // Why not awaited here: setup can take seconds, and a plain shell opens either way.
  ready.catch((error: unknown) => {
    console.warn('[claude-profile] Could not set up the project Claude account:', error)
  })
  // Why the empty pointer: the `claude` shell function would otherwise re-read the selection.
  const envPatch: ClaudeEnvPatch = { [CLAUDE_PROFILE_POINTER_ENV]: '', CLAUDE_CONFIG_DIR: home }
  return {
    envPatch,
    preparation: {
      configDir: home,
      runtime: 'host',
      wslDistro: null,
      wslLinuxConfigDir: null,
      envPatch,
      provenance: `profile:${binding.accountId}`
    },
    ready
  }
}
