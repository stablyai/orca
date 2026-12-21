import { defaultClaudeConfigDir, claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import {
  CLAUDE_AUTH_ENV_VARS,
  applyClaudeEnvPatch,
  applyClaudeLaunchPreparation
} from '../../../claude-accounts/runtime-auth/environment'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV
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

/** Prepares a pinned worker account, otherwise the current desktop selection. */
export async function prepareClaudeLaunchAccount(
  router:
    | (Pick<ClaudeProfileRouter, 'prepareLaunch' | 'systemDefaultHome'> &
        Partial<Pick<ClaudeProfileRouter, 'prepareAccount'>>)
    | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  pinnedAccountId?: string
): Promise<ClaudeAccountRecipe> {
  if (pinnedAccountId) {
    if (router && !router.prepareAccount) {
      throw new Error('Claude account router cannot prepare a pinned account')
    }
    const home = router?.prepareAccount ? await router.prepareAccount(pinnedAccountId) : recordHome
    applyClaudeEnvPatch(
      env,
      { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home },
      { stripAuthEnv: true }
    )
    delete env[CLAUDE_PROFILE_POINTER_ENV]
    return { route: 'managed', accountId: pinnedAccountId, home }
  }
  if (!router) {
    const home = followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
    return { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
  }
  const preparation = await router.prepareLaunch()
  const home =
    preparation.provenance === 'system'
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : preparation.configDir
  applyClaudeLaunchPreparation(env, preparation)
  return preparation.provenance.startsWith('profile:')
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
  const home = await claudeLaunchAccountHome(router, env, recordHome, followDesktopSelection)
  return { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
}

/** The home a launch runs under now: the current selection, not the record's old home. */
export async function claudeLaunchAccountHome(
  router: Pick<ClaudeProfileRouter, 'systemDefaultHome'> | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection: boolean
): Promise<string> {
  if (router) {
    return resolveStructuredClaudeAccountHomePath({
      launchEnv: env,
      wslDistro: null,
      purpose: 'identity',
      getClaudeConfigDirectory: () => router.systemDefaultHome()
    })
  }
  return followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
}

export function claudePinnedAccountEnvDeletions(
  initial: readonly string[],
  accountId: string | undefined,
  env: NodeJS.ProcessEnv
): string[] {
  return [
    ...initial,
    ...(accountId
      ? [
          ...CLAUDE_AUTH_ENV_VARS,
          CLAUDE_PROFILE_POINTER_ENV,
          ...(!env.ANTHROPIC_CUSTOM_HEADERS ? ['ANTHROPIC_CUSTOM_HEADERS'] : [])
        ]
      : [])
  ]
}
