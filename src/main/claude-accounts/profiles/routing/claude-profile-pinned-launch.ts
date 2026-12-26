// A launch pinned to one saved Claude account (a bot's own), whatever the host selects. It runs only
// on that account's own sign-in: never System default's, the selection's or another account's.
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../sign-in/claude-account-folder'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '#shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeProfileRouter } from './claude-profile-router'
import { claudeBotAccountUnavailable } from './claude-profile-launch-errors'
import { isClaudeProfileHomeDirectory } from '../claude-profile-homes'

type PinRouter = Pick<
  ClaudeProfileRouter,
  'savedAccount' | 'describe' | 'accountLogin' | 'prepareManagedLaunch'
>

/** A confirmed sign-out holds until Orca signs the account in again. */
export function isClaudeAccountMarkedSignedOut(
  account: Pick<ClaudeManagedAccount, 'lastAuthenticatedAt' | 'signedOutAt'>
): boolean {
  return account.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt
}

/** Refused once the account is removed, marked signed out, or a WSL one. */
function assertPinnedClaudeAccountUsable(
  router: Pick<PinRouter, 'savedAccount'>,
  accountId: string
): void {
  const saved = router.savedAccount(accountId)
  if (!saved || saved.managedAuthRuntime === 'wsl' || isClaudeAccountMarkedSignedOut(saved)) {
    throw claudeBotAccountUnavailable()
  }
}

function assertPinnedClaudeAccountSignedIn(router: PinRouter, accountId: string): void {
  assertPinnedClaudeAccountUsable(router, accountId)
  if (!router.accountLogin(accountId)) {
    throw claudeBotAccountUnavailable()
  }
}

/** `prepareLaunch` for a pinned account. No selection pointer: a nested `claude` must not follow
 *  the host selection away from the pin. */
export async function preparePinnedClaudeLaunch(
  router: PinRouter,
  accountId: string,
  refreshWaitMs?: number
): Promise<ClaudeRuntimeAuthPreparation> {
  assertPinnedClaudeAccountSignedIn(router, accountId)
  const profile = router.describe(accountId)
  await router.prepareManagedLaunch(profile, false, refreshWaitMs)
  // The login can go while the refresh runs; refuse rather than start Claude signed out.
  assertPinnedClaudeAccountSignedIn(router, accountId)
  if (!(await isClaudeProfileHomeDirectory(profile.home))) {
    throw claudeBotAccountUnavailable()
  }
  return {
    configDir: profile.home,
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: { CLAUDE_CONFIG_DIR: profile.home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: profile.home },
    provenance: `profile:${accountId}`,
    readingAccount: { accountId, runtime: 'host', wslDistro: null }
  }
}

/** The pinned account's folder. `identity` only names it, so a sweep that compares accounts never
 *  fails on one that is signed out or removed. */
export async function pinnedClaudeHomeAsync(
  router: Pick<ClaudeProfileRouter, 'savedAccount' | 'accountHome' | 'userHome'>,
  accountId: string,
  availability: 'checked' | 'identity'
): Promise<string> {
  const home = router.accountHome(accountId)
  if (availability === 'identity') {
    return home
  }
  assertPinnedClaudeAccountUsable(router, accountId)
  const login = await readClaudeFolderLoginAsync(await claudeStateFileAsync(home, router.userHome))
  if (!login || !(await isClaudeProfileHomeDirectory(home))) {
    throw claudeBotAccountUnavailable()
  }
  return home
}
