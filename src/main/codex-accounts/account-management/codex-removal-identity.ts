import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { assertManagedAccountEmail } from '../../../shared/agent-accounts/managed-account-display-names'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { CodexAuthIdentity } from '../credentials/codex-auth-identity'
import { isMissingManagedCodexHome } from '../managed-homes/host-codex-managed-home-ownership'

const CODEX_HOME_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Codex folder to check who is signed in there. Nothing was removed; try again."

// Only sign-in files: the history the cleanup keeps may hold the only copy of conversations. A
// home Orca could not confirm it owns may hold another login's, so it gets no delete instruction.
export const codexHomeLeftMessage = (home: string, removal: 'left' | 'refused'): string =>
  removal === 'refused'
    ? `Removed the account, but Orca left ${home} in place because it couldn't confirm that folder belongs to this account. It may hold another sign-in; don't delete anything there unless you know whose it is.`
    : `Removed the account, but Orca could not finish deleting its sign-in from ${home}. Delete auth.json there, but keep history.jsonl, sessions and archived_sessions: they may hold its only conversation copies.`

/** The login the home holds now (a WSL row's saved email can be stale); the saved one only when the
 *  home or its auth.json is provably absent. A login without a readable email refuses. */
async function codexHomeLoginForRemoval(
  readIdentityFromHome: (home: string, accountId: string) => Promise<CodexAuthIdentity>,
  account: CodexManagedAccount
): Promise<{ email: string; workspaceAccountId: string | null }> {
  let identity: CodexAuthIdentity
  try {
    identity = await readIdentityFromHome(account.managedHomePath, account.id)
  } catch (error) {
    if (isDefinitiveAbsence(error) || isMissingManagedCodexHome(error)) {
      return { email: account.email, workspaceAccountId: account.workspaceAccountId ?? null }
    }
    console.warn('[codex-accounts] Could not read the managed home before removal:', error)
    throw new Error(CODEX_HOME_UNVERIFIED_MESSAGE)
  }
  if (identity.email === null) {
    throw new Error(CODEX_HOME_UNVERIFIED_MESSAGE)
  }
  return { email: identity.email, workspaceAccountId: identity.workspaceAccountId }
}

/** The confirmed login's email and, for a Codex row, its workspace ID. */
export type CodexRemovalExpected = [email?: string, workspaceAccountId?: string | null]

/** Same email, another workspace: removal would delete a login the user did not confirm. */
function assertCodexRemovalWorkspace(
  expected: string | null | undefined,
  current: string | null
): void {
  if (expected && current && expected !== current) {
    throw new Error(
      'This account is now signed in to a different workspace. Nothing was removed; check it and try again.'
    )
  }
}

/** Refuses a confirmed removal whose home now signs in another email or workspace. */
export async function assertCodexRemovalLogin(
  readIdentityFromHome: (home: string, accountId: string) => Promise<CodexAuthIdentity>,
  account: CodexManagedAccount,
  ...[email, workspaceAccountId]: CodexRemovalExpected
): Promise<void> {
  if (email !== undefined) {
    const login = await codexHomeLoginForRemoval(readIdentityFromHome, account)
    assertManagedAccountEmail(email, () => login.email)
    assertCodexRemovalWorkspace(workspaceAccountId, login.workspaceAccountId)
  }
}
