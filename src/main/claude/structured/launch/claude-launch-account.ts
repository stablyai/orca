import { resolve } from 'node:path'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { defaultClaudeConfigDir, claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import { claudeLaunchDestinationHome } from './claude-launch-destination-home'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeProfileMissing } from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { applyClaudeEnvPatch } from '../../../claude-accounts/runtime-auth/environment'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { claudeLaunchExternalAuth, claudeUsesExternalAuth } from '../startup/claude-external-auth'

function sameClaudeConfigPath(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const [left, right] = [resolve(a), resolve(b)]
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function stripClaudeProfileRoutingEnv(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): void {
  const keys = [CLAUDE_PROFILE_POINTER_ENV, CLAUDE_INJECTED_CONFIG_DIR_ENV]
  const upper = platform === 'win32' ? new Set(keys.map((key) => key.toUpperCase())) : null
  for (const existing of Object.keys(env)) {
    if (upper ? upper.has(existing.toUpperCase()) : keys.includes(existing)) {
      delete env[existing]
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

/** The account a launch runs under is the current selection, or an explicit target; the receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  targetAccountId?: string | null
): Promise<ClaudeAccountRecipe> {
  if (targetAccountId !== undefined) {
    if (claudeUsesExternalAuth({ launch: claudeLaunchExternalAuth(env) })) {
      throw new AgentSessionPreSpawnError(
        new Error('This Claude launch uses external authentication.'),
        { reason: 'managedAccountEnvOverride' }
      )
    }
    if (!router) {
      throw new AgentSessionPreSpawnError(
        new Error('Explicit Claude account target is unsupported on this host.'),
        { reason: 'launchPreparationFailed' }
      )
    }
    const preparation = await router.prepareAccountLaunch(targetAccountId)
    stripClaudeProfileRoutingEnv(env)
    const systemDefaultHome = router.systemDefaultHome()
    const configuredDir = readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR')?.trim()
    const home = claudeLaunchDestinationHome(preparation, env, systemDefaultHome)
    if (
      preparation.provenance === 'system' &&
      !sameClaudeConfigPath(configuredDir || home, systemDefaultHome)
    ) {
      throw new AgentSessionPreSpawnError(
        new Error('Claude launch config directory overrides the explicit account target.'),
        { reason: 'managedAccountEnvOverride' }
      )
    }
    applyClaudeEnvPatch(env, preparation.envPatch)
    return targetAccountId !== null
      ? { route: 'managed', accountId: targetAccountId, home }
      : { route: 'system', home, configDir: configuredDir || null }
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
  followDesktopSelection = false,
  targetAccountId?: string | null
): Promise<Record<string, string>> {
  if (targetAccountId !== undefined) {
    if (!router) {
      throw new AgentSessionPreSpawnError(
        new Error('Explicit Claude account target is unsupported on this host.'),
        { reason: 'launchPreparationFailed' }
      )
    }
    if (targetAccountId === null) {
      return { ...env }
    }
    const saved =
      targetAccountId.length > 0 && targetAccountId.trim() === targetAccountId
        ? router.savedAccount(targetAccountId)
        : undefined
    if (!saved || saved.managedAuthRuntime === 'wsl') {
      throw claudeProfileMissing()
    }
    if (router.coveredBySystemDefault(targetAccountId)) {
      return { ...env }
    }
    const home = router.accountHome(targetAccountId)
    return { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
  }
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
