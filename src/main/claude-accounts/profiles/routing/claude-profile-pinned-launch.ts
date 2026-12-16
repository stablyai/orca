// A launch pinned to one saved Claude account (a bot's own), whatever the host selects. It never
// falls back to the selection or another account: a removed or signed-out account is refused.
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileRouter } from './claude-profile-router'
import { claudeBotAccountUnavailable, claudeProfileMissing } from './claude-profile-launch-errors'
import {
  isClaudeProfileHomeDirectory,
  prepareClaudeProfileForLaunch
} from './claude-profile-launch-preparation'

type PinRouter = Pick<
  ClaudeProfileRouter,
  | 'savedAccount'
  | 'describe'
  | 'accountLogin'
  | 'coveredBySystemDefault'
  | 'envReady'
  | 'setUp'
  | 'systemDefaultHome'
  | 'removedSince'
>

/** The pinned account's folder; refused once the account is removed (or is a WSL one). */
export function pinnedClaudeAccountProfile(
  router: Pick<PinRouter, 'savedAccount' | 'describe'>,
  accountId: string
): ClaudeProfileDescriptor {
  const saved = router.savedAccount(accountId)
  if (!saved || saved.managedAuthRuntime === 'wsl') {
    throw claudeBotAccountUnavailable()
  }
  return router.describe(accountId)
}

/** Whether a launch pinned to `accountId` could start now, read without side effects. */
export async function pinnedClaudeAccountState(
  router: Pick<PinRouter, 'savedAccount' | 'accountLogin' | 'coveredBySystemDefault' | 'envReady'>,
  accountId: string
): Promise<'usable' | 'missing' | 'signedOut'> {
  const saved = router.savedAccount(accountId)
  if (!saved || saved.managedAuthRuntime === 'wsl') {
    return 'missing'
  }
  // System default's login is read from the login shell's environment.
  await router.envReady
  return router.accountLogin(accountId) || router.coveredBySystemDefault(accountId)
    ? 'usable'
    : 'signedOut'
}

/** Its own folder, or null when its login lives in System default; refused when signed out. */
function pinnedClaudeProfile(router: PinRouter, accountId: string): ClaudeProfileDescriptor | null {
  const profile = pinnedClaudeAccountProfile(router, accountId)
  if (router.accountLogin(accountId)) {
    return profile
  }
  if (router.coveredBySystemDefault(accountId)) {
    return null
  }
  throw claudeBotAccountUnavailable()
}

/** `prepareLaunch` for a pinned account. No selection pointer: a nested `claude` must not follow
 *  the host selection away from the pin. */
export async function preparePinnedClaudeLaunch(
  router: PinRouter,
  accountId: string,
  refreshWaitMs?: number
): Promise<ClaudeRuntimeAuthPreparation> {
  await router.envReady
  const profile = pinnedClaudeProfile(router, accountId)
  if (profile) {
    const removed = router.removedSince(accountId)
    await prepareClaudeProfileForLaunch(profile, (v) => router.setUp(v), refreshWaitMs, removed)
      // A bot account removed meanwhile is unavailable, not a setup problem.
      .catch((error: unknown) => {
        throw removed() ? claudeBotAccountUnavailable() : error
      })
    const folder = await isClaudeProfileHomeDirectory(profile.home)
    // Its removal can also begin during this check, waiting on a refresh that is still running.
    if (removed()) {
      throw claudeBotAccountUnavailable()
    }
    if (!folder) {
      throw claudeProfileMissing()
    }
    // The login can go while the refresh runs; refuse rather than start Claude signed out.
    if (!router.accountLogin(accountId)) {
      throw claudeBotAccountUnavailable()
    }
  }
  const home = profile?.home ?? null
  return {
    configDir: home ?? router.systemDefaultHome(),
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: home ? { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home } : {},
    provenance: profile ? `profile:${accountId}` : 'system',
    readingAccount: { accountId: profile ? accountId : null, runtime: 'host', wslDistro: null }
  }
}
