import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { CodexAuthIdentity } from '../credentials/codex-auth-identity'

const CODEX_HOME_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Codex folder to check who is signed in there. Nothing was removed; try again."

// Only sign-in files: the history the cleanup keeps may hold the only copy of conversations.
export const codexHomeLeftMessage = (home: string): string =>
  `Removed the account, but Orca could not finish deleting its sign-in from ${home}. Delete auth.json there, but keep history.jsonl, sessions and archived_sessions: they may hold its only conversation copies.`

/** The login the home holds now (a WSL row's saved email can be stale); the saved one when the home holds none. */
export async function codexHomeEmailForRemoval(
  readIdentityFromHome: (home: string, accountId: string) => Promise<CodexAuthIdentity>,
  account: CodexManagedAccount
): Promise<string> {
  try {
    const identity = await readIdentityFromHome(account.managedHomePath, account.id)
    return identity.email ?? account.email
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return account.email
    }
    console.warn('[codex-accounts] Could not read the managed home before removal:', error)
    throw new Error(CODEX_HOME_UNVERIFIED_MESSAGE)
  }
}
