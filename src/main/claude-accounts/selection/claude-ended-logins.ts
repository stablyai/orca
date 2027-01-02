import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import type { ClaudeOAuthCredentialReadResult } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import {
  hasSecureStorageOverride,
  readCachedCredentialsFile
} from './claude-system-default-sign-in'

/** When the stored tokens stop working; undefined when none is stored or one names no expiry. */
function storedLoginEnd(login: ClaudeOAuthCredentialReadResult): number | undefined {
  const access = login.token ? login.accessTokenExpiresAt : 0
  const refresh = login.hasRefreshableCredentials ? login.refreshTokenExpiresAt : 0
  return access === undefined || refresh === undefined
    ? undefined
    : Math.max(access, refresh) || undefined
}

async function loginFileEnded(home: string, accountCount: number): Promise<boolean> {
  const file = join(home, '.credentials.json')
  try {
    const signature = fileStatSignature(await stat(file, { bigint: true }))
    const login = await readCachedCredentialsFile(file, signature, accountCount)
    return ((login && storedLoginEnd(login)) ?? Infinity) <= Date.now()
  } catch {
    // A missing file proves nothing: Claude may keep the login elsewhere.
    return false
  }
}

/** Marks host accounts whose login file proves their login ended. Never on macOS, where the
 *  Keychain holds the login and a list must not read it. */
export async function withEndedClaudeLogins(
  state: ClaudeRateLimitAccountsState
): Promise<ClaudeRateLimitAccountsState> {
  if (
    process.platform === 'darwin' ||
    !state.accounts.length ||
    (await hasSecureStorageOverride())
  ) {
    return state
  }
  const accounts = await Promise.all(
    state.accounts.map(async (account): Promise<ClaudeManagedAccountSummary> => {
      const { home, needsSignIn, runsOnSystemDefault } = account
      return home &&
        !needsSignIn &&
        !runsOnSystemDefault &&
        (await loginFileEnded(home, state.accounts.length))
        ? ({ ...account, needsSignIn: true } satisfies AddedReplyField<
            ClaudeManagedAccountSummary,
            'needsSignIn'
          >)
        : account
    })
  )
  return { ...state, accounts }
}
