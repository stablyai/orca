import { lstat } from 'node:fs/promises'
import type { ClaudeProfileRouter } from './claude-profile-router'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../sign-in/claude-account-folder'
import { claudeProfileMissing } from './claude-profile-launch-errors'
import { pinnedClaudeHomeAsync } from './claude-profile-pinned-launch'

/** `routedHome` without blocking main: chat reads run once per options read and send. A pinned
 *  account (a bot's own) replaces the selection. */
export async function claudeRoutedHomeAsync(
  router: Pick<
    ClaudeProfileRouter,
    | 'selectedProfile'
    | 'savedAccount'
    | 'savedAccounts'
    | 'accountHome'
    | 'userConfigDir'
    | 'userHome'
  >,
  availability: 'checked' | 'identity' = 'checked',
  pinnedAccountId?: string | null
): Promise<string | null> {
  if (pinnedAccountId) {
    return pinnedClaudeHomeAsync(router, pinnedAccountId, availability)
  }
  const profile = router.selectedProfile()
  if (!profile) {
    return null
  }
  const login = (configDir: string | undefined) =>
    claudeStateFileAsync(configDir, router.userHome).then(readClaudeFolderLoginAsync)
  if (!(await login(profile.home))) {
    // Reuse a matching System default login until the account signs in separately.
    const saved = router.savedAccount(profile.accountId)
    const systemDefault = await login(router.userConfigDir())
    if (saved && systemDefault && isSameClaudeLogin(saved, systemDefault)) {
      return null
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
