import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../lifecycle/claude-structured-acquisition-message'
import { claudeHostLaunchEnv } from '../../../claude-accounts/profiles/routing/claude-account-usage-preparation'
import type { StructuredAgentSessionRuntimeDeps } from '../../../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isClaudeEnvSwitchOn } from '../../configuration/claude-env-switch'
import { defaultClaudeConfigDir, claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import {
  applyClaudeEnvPatch,
  isAuthLikeCustomHeaders
} from '../../../claude-accounts/runtime-auth/environment'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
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

/** The account a launch runs under is the current selection; the receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false
): Promise<ClaudeAccountRecipe> {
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
  applyClaudeEnvPatch(env, preparation.envPatch)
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

export function pooledClaudeAccount(
  prepared:
    | Awaited<
        ReturnType<NonNullable<StructuredAgentSessionRuntimeDeps['prepareLaunchAccountHome']>>
      >
    | undefined
) {
  return prepared && 'home' in prepared && prepared.route === 'managed' && prepared.accountId
    ? {
        route: 'managed' as const,
        accountId: prepared.accountId,
        home: requireLegacyAgentSessionAccountHome(prepared.home).path
      }
    : null
}

export function applyClaudePoolHome(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  home: string
) {
  if (!router) {
    throw new Error('Managed chat routing requires a Claude profile router.')
  }
  applyClaudeEnvPatch(env, claudeHostLaunchEnv(router.pointerPath, home))
}

const SUBSCRIPTION_BYPASS_ENV = new Set<string>([
  ...CLAUDE_NON_SUBSCRIPTION_ENV,
  'CLAUDE_CODE_USE_FOUNDRY'
])

/** Checks the final spawn env: Project variables merge, and declined API keys drop, after launch resolution. */
export async function assertClaudePoolSubscriptionEnv(
  _cwd: string,
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  const bypasses = Object.entries(env).some(([key, value]) => {
    const name = platform === 'win32' ? key.toUpperCase() : key
    if (name === 'ANTHROPIC_CUSTOM_HEADERS') {
      return isAuthLikeCustomHeaders(value)
    }
    return (
      SUBSCRIPTION_BYPASS_ENV.has(name) &&
      (name.startsWith('CLAUDE_CODE_USE_') ? isClaudeEnvSwitchOn(value) : value.trim() !== '')
    )
  })
  if (bypasses) {
    throw new Error('Managed chat routing requires Claude subscription authentication.')
  }
}
