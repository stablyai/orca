// A launch pinned to one saved Claude account (a bot's own), whatever the host selects. It runs only
// on that account's own sign-in: never System default's, the selection's or another account's.
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync,
  type ClaudeFolderLogin
} from '../../sign-in/claude-account-folder'
import { isClaudeFolderLoginForAccount } from '../../selection/observed-claude-managed-login'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '#shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeProfileRouter } from './claude-profile-router'
import { claudeBotAccountUnavailable } from './claude-profile-launch-errors'
import { isClaudeProfileHomeDirectory } from '../claude-profile-homes'

type PinRouter = Pick<
  ClaudeProfileRouter,
  | 'savedAccount'
  | 'savedAccounts'
  | 'describe'
  | 'accountLogin'
  | 'prepareManagedLaunch'
  | 'removedSince'
>

/** A confirmed sign-out holds until Orca signs the account in again. */
export function isClaudeAccountMarkedSignedOut(
  account: Pick<ClaudeManagedAccount, 'lastAuthenticatedAt' | 'signedOutAt'>
): boolean {
  return account.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt
}

/** Whether a launch pinned to `accountId` could start now, read without side effects. */
export function pinnedClaudeAccountState(
  router: Pick<PinRouter, 'savedAccount' | 'savedAccounts' | 'accountLogin'>,
  accountId: string
): PinnedClaudeAccountState {
  // Only a saved id names a folder: a typed one can hold characters no account folder may.
  const login = router.savedAccount(accountId) ? router.accountLogin(accountId) : null
  return pinnedAccountStateFor(router, accountId, login)
}

type PinnedClaudeAccountState = 'usable' | 'missing' | 'signedOut'

/** `signedOut` covers a folder that holds another account's login. */
function pinnedAccountStateFor(
  router: Pick<PinRouter, 'savedAccount' | 'savedAccounts'>,
  accountId: string,
  login: ClaudeFolderLogin | null
): PinnedClaudeAccountState {
  const saved = router.savedAccount(accountId)
  if (!saved || saved.managedAuthRuntime === 'wsl') {
    return 'missing'
  }
  return login &&
    !isClaudeAccountMarkedSignedOut(saved) &&
    isClaudeFolderLoginForAccount(router.savedAccounts(), saved, login)
    ? 'usable'
    : 'signedOut'
}

function assertPinnedClaudeAccountSignedIn(
  router: Pick<PinRouter, 'savedAccount' | 'savedAccounts'>,
  accountId: string,
  login: ClaudeFolderLogin | null
): void {
  if (pinnedAccountStateFor(router, accountId, login) !== 'usable') {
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
  assertPinnedClaudeAccountSignedIn(router, accountId, router.accountLogin(accountId))
  const profile = router.describe(accountId)
  const removed = router.removedSince(accountId)
  await router
    .prepareManagedLaunch(profile, false, refreshWaitMs)
    // An account removed meanwhile is unavailable, not a setup problem.
    .catch((error: unknown) => {
      throw removed() ? claudeBotAccountUnavailable() : error
    })
  const folder = await isClaudeProfileHomeDirectory(profile.home)
  // Its removal can also begin during this check, waiting on a refresh that is still running.
  if (removed() || !folder) {
    throw claudeBotAccountUnavailable()
  }
  // The login can go while the refresh runs; refuse rather than start Claude signed out.
  assertPinnedClaudeAccountSignedIn(router, accountId, router.accountLogin(accountId))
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
  router: Pick<ClaudeProfileRouter, 'savedAccount' | 'savedAccounts' | 'accountHome' | 'userHome'>,
  accountId: string,
  availability: 'checked' | 'identity'
): Promise<string> {
  const home = router.accountHome(accountId)
  if (availability === 'identity') {
    return home
  }
  const login = await readClaudeFolderLoginAsync(await claudeStateFileAsync(home, router.userHome))
  assertPinnedClaudeAccountSignedIn(router, accountId, login)
  if (!(await isClaudeProfileHomeDirectory(home))) {
    throw claudeBotAccountUnavailable()
  }
  return home
}
