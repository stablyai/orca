import { resolve } from 'node:path'
import { defaultClaudeConfigDir, claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { applyClaudeEnvPatch } from '../../../claude-accounts/runtime-auth/environment'
import { preparePinnedClaudeLaunch } from '../../../claude-accounts/profiles/routing/claude-profile-pinned-launch'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'

/** A WSL host has no local router; its desktop sends the profile pointer for every account choice. */
export async function followsDesktopClaudeSelection(
  overlay: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  return (
    Boolean(overlay?.[CLAUDE_PROFILE_POINTER_ENV]) &&
    env[ORCAD_WSL_HOST_ENV] === '1' &&
    (await isWslGuestProcessAsync(env, platform))
  )
}

/** The account a launch runs under is the current selection, or the chat's pinned account (a
 *  bot's own); the receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  pinnedAccountId?: string | null
): Promise<ClaudeAccountRecipe> {
  if (!router) {
    const home = followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
    return { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
  }
  const preparation = pinnedAccountId
    ? await preparePinnedClaudeLaunch(router, pinnedAccountId)
    : await router.prepareLaunch()
  const home =
    preparation.provenance === 'system'
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          pinnedAccountId,
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : preparation.configDir
  applyClaudeEnvPatch(env, preparation.envPatch)
  if (pinnedAccountId) {
    // An inherited pointer would let a nested `claude` follow the host selection away from the pin.
    delete env[CLAUDE_PROFILE_POINTER_ENV]
    if (preparation.provenance === 'system') {
      // System default's own folder, not one an earlier launch left in the env: the recipe's
      // configDir picks the credentials plan reads use.
      setSystemDefaultConfigDir(env, router.userConfigDir(true))
    }
  }
  return preparation.provenance.startsWith('profile:')
    ? { route: 'managed', accountId: preparation.provenance.slice('profile:'.length), home }
    : { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
}

/** `configured` is spelled as the user set it, and an inherited value naming the same folder keeps
 *  its own spelling: Keychain lookups compare it literally, as an unpinned System default launch
 *  does. */
function setSystemDefaultConfigDir(env: Record<string, string>, configured: string | undefined) {
  delete env[CLAUDE_INJECTED_CONFIG_DIR_ENV]
  const inherited = env.CLAUDE_CONFIG_DIR?.trim()
  if (!configured?.trim()) {
    delete env.CLAUDE_CONFIG_DIR
  } else if (!inherited || resolve(inherited) !== resolve(configured.trim())) {
    env.CLAUDE_CONFIG_DIR = configured
  }
}

/** Inherited keys a pinned launch's child must not keep: the spawn merges Orca's own environment
 *  under the launch env, so deleting the pointer from the launch env alone is not enough. */
export function pinnedLaunchEnvToDelete(pinnedAccountId: string | null | undefined): string[] {
  return pinnedAccountId ? [CLAUDE_PROFILE_POINTER_ENV] : []
}

/** Pins the account a launch would run under now, without preparing its folder: managed settings
 *  can refuse flags per account, so flag checks must ask as that account. */
export async function withClaudeLaunchAccountPin(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  pinnedAccountId?: string | null
): Promise<Record<string, string>> {
  const home = router
    ? await resolveStructuredClaudeAccountHomePath({
        launchEnv: env,
        wslDistro: null,
        purpose: 'identity',
        pinnedAccountId,
        getClaudeConfigDirectory: () => router.systemDefaultHome()
      })
    : followDesktopSelection
      ? defaultClaudeConfigDir(env)
      : recordHome
  return { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
}
