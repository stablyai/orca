import { defaultClaudeConfigDir, claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { applyClaudeEnvPatch } from '../../../claude-accounts/runtime-auth/environment'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'

export const CLAUDE_CODE_OAUTH_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN'

export function hasExplicitClaudeOAuthToken(
  overlay: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!overlay) {
    return false
  }
  let effective: string | undefined
  for (const [key, value] of Object.entries(overlay)) {
    if ((platform === 'win32' ? key.toUpperCase() : key) === CLAUDE_CODE_OAUTH_TOKEN_ENV) {
      effective = value
    }
  }
  return Boolean(effective?.trim())
}

function stripClaudeOAuthToken(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): void {
  for (const key of Object.keys(env)) {
    if ((platform === 'win32' ? key.toUpperCase() : key) === CLAUDE_CODE_OAUTH_TOKEN_ENV) {
      delete env[key]
    }
  }
}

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

/** The account a launch runs under is the current selection; the receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  options?: {
    overlay?: Readonly<Record<string, string>>
    platform?: NodeJS.Platform
  }
): Promise<ClaudeAccountRecipe> {
  if (!router) {
    const home = followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
    return { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
  }
  const preparation = await router.prepareLaunch()
  const managed = preparation.provenance.startsWith('profile:')
  const platform = options?.platform ?? process.platform
  const home =
    preparation.provenance === 'system'
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : preparation.configDir
  // A managed saved account authenticates from its own CLAUDE_CONFIG_DIR; strip any inherited
  // CLAUDE_CODE_OAUTH_TOKEN so another account's shell token cannot override it, while keeping
  // proxy credentials (ANTHROPIC_BASE_URL / API key) and explicit per-launch overlay tokens intact.
  if (managed && !hasExplicitClaudeOAuthToken(options?.overlay, platform)) {
    stripClaudeOAuthToken(env, platform)
  }
  applyClaudeEnvPatch(env, preparation.envPatch, { platform })
  return managed
    ? { route: 'managed', accountId: preparation.provenance.slice('profile:'.length), home }
    : { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
}

/** Pins the account a launch would run under now, without preparing its folder: managed settings
 *  can refuse flags per account, so flag checks must ask as that account. */
export async function withClaudeLaunchAccountPin(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false
): Promise<Record<string, string>> {
  const home = router
    ? await resolveStructuredClaudeAccountHomePath({
        launchEnv: env,
        wslDistro: null,
        purpose: 'identity',
        getClaudeConfigDirectory: () => router.systemDefaultHome()
      })
    : followDesktopSelection
      ? defaultClaudeConfigDir(env)
      : recordHome
  return { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
}
