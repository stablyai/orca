import { lstat } from 'node:fs/promises'
import type { ClaudeProfileRouter } from './claude-profile-router'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../sign-in/claude-account-folder'
import { claudeBotAccountUnavailable, claudeProfileMissing } from './claude-profile-launch-errors'
import { pinnedClaudeAccountProfile } from './claude-profile-pinned-launch'

/** `routedHome` without blocking main: chat reads run once per options read and send.
 *  `pinnedAccountId` (a bot's own account) replaces the selection and is refused, never swapped
 *  for another, once it is removed or signed out; `identity` still names it, so a sweep that only
 *  compares accounts never fails on it. */
export async function claudeRoutedHomeAsync(
  router: Pick<
    ClaudeProfileRouter,
    | 'selectedProfile'
    | 'describe'
    | 'accountHome'
    | 'savedAccount'
    | 'userConfigDir'
    | 'userHome'
    | 'envReady'
  >,
  availability: 'checked' | 'identity' = 'checked',
  pinnedAccountId?: string | null
): Promise<string | null> {
  const pinnedSaved = pinnedAccountId ? router.savedAccount(pinnedAccountId) : undefined
  if (
    pinnedAccountId &&
    availability === 'identity' &&
    (!pinnedSaved || pinnedSaved.managedAuthRuntime === 'wsl')
  ) {
    return router.accountHome(pinnedAccountId)
  }
  const profile = pinnedAccountId
    ? pinnedClaudeAccountProfile(router, pinnedAccountId)
    : router.selectedProfile()
  if (!profile) {
    return null
  }
  const login = (configDir: string | undefined) =>
    claudeStateFileAsync(configDir, router.userHome).then(readClaudeFolderLoginAsync)
  if (!(await login(profile.home))) {
    // Reuse a matching System default login until the account signs in separately.
    const saved = router.savedAccount(profile.accountId)
    if (pinnedAccountId) {
      // System default's folder can come from the login shell; judging before it is read would
      // refuse a signed-in pin at startup, or name its own folder to an identity read (the chip)
      // while the launch runs in System default's.
      await router.envReady
    }
    const systemDefault = await login(router.userConfigDir())
    if (saved && systemDefault && isSameClaudeLogin(saved, systemDefault)) {
      return null
    }
    if (pinnedAccountId && availability === 'checked') {
      throw claudeBotAccountUnavailable()
    }
  }
  if (availability === 'checked' && !(await lstat(profile.home).catch(() => null))?.isDirectory()) {
    throw claudeProfileMissing()
  }
  return profile.home
}

/** Compare pre-routing terminals against the selection; null means no account is selected. */
export function claudeSystemDefaultRunsAnotherAccount(
  router: Pick<
    ClaudeProfileRouter,
    'selectedProfile' | 'accountLogin' | 'savedAccount' | 'systemDefaultLogin'
  >
): boolean | null {
  const profile = router.selectedProfile()
  if (!profile) {
    return null
  }
  const selected = router.accountLogin(profile.accountId) ?? router.savedAccount(profile.accountId)
  const systemDefault = router.systemDefaultLogin(5_000)
  return !selected || !systemDefault || !isSameClaudeLogin(selected, systemDefault)
}
