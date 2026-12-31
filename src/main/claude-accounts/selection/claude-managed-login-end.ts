import { stat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import type { ClaudeOAuthCredentialReadResult } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import type { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { claudeStateFileAsync } from '../sign-in/claude-account-folder'

type LoginEnd = NonNullable<ClaudeManagedAccount['loginEnds']>

// Claude renews at 5 minutes left.
const RENEWAL_LEAD_MS = 5 * 60_000

/** When neither stored login works any more; undefined when one names no expiry. */
export function storedClaudeLoginEnd(login: ClaudeOAuthCredentialReadResult): LoginEnd | undefined {
  const access = login.token ? login.accessTokenExpiresAt : 0
  const refresh = login.hasRefreshableCredentials ? login.refreshTokenExpiresAt : 0
  return access === undefined || refresh === undefined
    ? undefined
    : { at: Math.max(access, refresh), unlessRunAfter: access - RENEWAL_LEAD_MS }
}

/** Whether the saved facts show a macOS login ended, without asking the Keychain. */
export async function savedClaudeLoginEnded(
  { loginEnds }: ClaudeManagedAccount,
  home: string
): Promise<boolean> {
  if (!loginEnds || loginEnds.at > Date.now()) {
    return false
  }
  try {
    // Claude rewrites its state on every run, so a later run may have renewed the login.
    const { mtimeMs } = await stat(await claudeStateFileAsync(home))
    return mtimeMs <= loginEnds.unlessRunAfter
  } catch {
    return false
  }
}

/** Keeps what a usage read already learned from the Keychain, for lists that must not read it. */
export function claudeLoginEndRecorder(
  router: ClaudeProfileRouter | undefined,
  accountId: string | null | undefined
): (login: ClaudeOAuthCredentialReadResult) => Promise<void> {
  const saved =
    process.platform === 'darwin' && accountId ? router?.savedAccount(accountId) : undefined
  return async (login) => {
    if (!saved || !router || login.unavailable) {
      return
    }
    const now = Date.now()
    const end = storedClaudeLoginEnd(login)
    const ended = end !== undefined && end.at <= now
    if (ended && (await savedClaudeLoginEnded(saved, router.accountHome(saved.id)))) {
      return
    }
    // Seen ended now: only a run after this read can have changed that.
    const loginEnds = ended ? { at: end.at, unlessRunAfter: now } : end
    // A sign-in during the read replaced the record, so this answer is about the old login.
    const index = router.savedAccounts().indexOf(saved)
    if (index !== -1 && !isDeepStrictEqual(saved.loginEnds, loginEnds)) {
      router.saveAccounts(router.savedAccounts().with(index, { ...saved, loginEnds }))
    }
  }
}
