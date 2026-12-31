import { stat } from 'node:fs/promises'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import type { ClaudeOAuthCredentialReadResult } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import type { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { claudeStateFileAsync } from '../sign-in/claude-account-folder'

/** When the stored tokens stop working: 0 with none stored, undefined when one names no expiry. */
export function storedClaudeLoginEnd(login: ClaudeOAuthCredentialReadResult): number | undefined {
  const access = login.token ? login.accessTokenExpiresAt : 0
  const refresh = login.hasRefreshableCredentials ? login.refreshTokenExpiresAt : 0
  return access === undefined || refresh === undefined ? undefined : Math.max(access, refresh)
}

/** Claude rewrites its state on every run and sign-in, so a later write may mean a new login. */
async function mayHaveChangedSince(home: string, checkedAt: number): Promise<boolean> {
  try {
    return (await stat(await claudeStateFileAsync(home))).mtimeMs > checkedAt
  } catch {
    return true
  }
}

/** Whether the saved facts prove a macOS login ended, without asking the Keychain. */
export async function savedClaudeLoginEnded(
  { loginEnds }: ClaudeManagedAccount,
  home: string
): Promise<boolean> {
  return (
    loginEnds !== undefined &&
    loginEnds.at <= Date.now() &&
    !(await mayHaveChangedSince(home, loginEnds.checkedAt))
  )
}

/** Keeps what a usage read learns from the Keychain, for lists that must not read it. Call before
 *  the read: a sign-in during it must count as later than the check. */
export function claudeLoginEndRecorder(
  router: ClaudeProfileRouter | undefined,
  accountId: string | null | undefined
): (login: ClaudeOAuthCredentialReadResult) => Promise<void> {
  const checkedAt = Date.now()
  const saved =
    process.platform === 'darwin' && accountId ? router?.savedAccount(accountId) : undefined
  return async (login) => {
    if (!saved || !router || login.unavailable) {
      return
    }
    const known = saved.loginEnds
    // No stored tokens prove nothing: the login may be kept elsewhere.
    const at = storedClaudeLoginEnd(login) || undefined
    if (
      at === known?.at &&
      (!known || !(await mayHaveChangedSince(router.accountHome(saved.id), known.checkedAt)))
    ) {
      return
    }
    // A sign-in during the read replaced the record, so this answer is about the old login.
    const index = router.savedAccounts().indexOf(saved)
    if (index !== -1) {
      const loginEnds = at === undefined ? undefined : { at, checkedAt }
      router.saveAccounts(router.savedAccounts().with(index, { ...saved, loginEnds }))
    }
  }
}
