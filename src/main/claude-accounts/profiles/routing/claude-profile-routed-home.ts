import { lstat } from 'node:fs/promises'
import type { ClaudeProfileRouter } from './claude-profile-router'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../sign-in/claude-account-folder'
import { claudeLoginMismatch, claudeProfileMissing } from './claude-profile-launch-errors'
import { CLAUDE_PROFILE_POINTER_LOGIN_MISMATCH } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'

type LoginReader = Pick<ClaudeProfileRouter, 'savedAccount' | 'accountLogin'>

export function claudeAccountLoginMismatch(router: LoginReader, accountId: string) {
  return claudeLoginMismatch(router.savedAccount(accountId), router.accountLogin(accountId))
}

/** The pointer file's content for the routed profile; '' is System default. */
export function claudePointerHome(router: LoginReader, profile: ClaudeProfileDescriptor | null) {
  return profile && claudeAccountLoginMismatch(router, profile.accountId)
    ? CLAUDE_PROFILE_POINTER_LOGIN_MISMATCH
    : (profile?.home ?? '')
}

/** `routedHome` without blocking main: chat reads run once per options read and send. */
export async function claudeRoutedHomeAsync(
  router: Pick<
    ClaudeProfileRouter,
    'selectedProfile' | 'savedAccount' | 'userConfigDir' | 'userHome'
  >,
  availability: 'checked' | 'identity' = 'checked'
): Promise<string | null> {
  const profile = router.selectedProfile()
  if (!profile) {
    return null
  }
  const login = (configDir: string | undefined) =>
    claudeStateFileAsync(configDir, router.userHome).then(readClaudeFolderLoginAsync)
  const saved = router.savedAccount(profile.accountId)
  const folderLogin = await login(profile.home)
  const mismatch = availability === 'checked' ? claudeLoginMismatch(saved, folderLogin) : null
  if (mismatch) {
    throw mismatch
  }
  if (!folderLogin) {
    // Reuse a matching System default login until the account signs in separately.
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
