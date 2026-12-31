import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { savedClaudeLoginEnded, storedClaudeLoginEnd } from './claude-managed-login-end'
import {
  hasSecureStorageOverride,
  readCachedCredentialsFile
} from './claude-system-default-sign-in'

async function loginFileEnded(home: string, accountCount: number): Promise<boolean> {
  const file = join(home, '.credentials.json')
  try {
    const signature = fileStatSignature(await stat(file, { bigint: true }))
    const login = await readCachedCredentialsFile(file, signature, accountCount)
    // A missing file or missing tokens prove nothing: the login may be kept elsewhere.
    const end = login && storedClaudeLoginEnd(login)
    return Boolean(end && end <= Date.now())
  } catch {
    return false
  }
}

/** Marks host accounts whose own login provably ended, without asking the macOS Keychain. */
export async function withEndedClaudeLogins(
  state: ClaudeRateLimitAccountsState,
  saved: readonly ClaudeManagedAccount[]
): Promise<ClaudeRateLimitAccountsState> {
  if (!state.accounts.length || (await hasSecureStorageOverride())) {
    return state
  }
  const accounts = await Promise.all(
    state.accounts.map(async (account): Promise<ClaudeManagedAccountSummary> => {
      const { id, home, needsSignIn, runsOnSystemDefault } = account
      const record = saved.find((entry) => entry.id === id)
      if (!home || !record || needsSignIn || runsOnSystemDefault) {
        return account
      }
      const ended =
        process.platform === 'darwin'
          ? await savedClaudeLoginEnded(record, home)
          : await loginFileEnded(home, saved.length)
      return ended
        ? ({ ...account, needsSignIn: true } satisfies AddedReplyField<
            ClaudeManagedAccountSummary,
            'needsSignIn'
          >)
        : account
    })
  )
  return { ...state, accounts }
}
