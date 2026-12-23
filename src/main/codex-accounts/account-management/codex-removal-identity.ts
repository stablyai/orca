import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { assertManagedAccountEmail } from '../../../shared/agent-accounts/managed-account-display-names'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { CodexAuthIdentity } from '../credentials/codex-auth-identity'
import { isMissingManagedCodexHome } from '../managed-homes/host-codex-managed-home-ownership'

const CODEX_HOME_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Codex folder to check who is signed in there. Nothing was removed; try again."
// A retry reads the same login again, so this names the route that removes by ID alone.
const CODEX_LOGIN_UNIDENTIFIED_MESSAGE =
  "Orca can't tell from here which login this account's Codex folder holds. Nothing was removed; remove it in Settings on the computer."

// Only sign-in files: the history the cleanup keeps may hold the only copy of conversations. A
// home Orca could not confirm it owns may hold another login's, so it gets no delete instruction.
export const codexHomeLeftMessage = (home: string, removal: 'left' | 'refused'): string =>
  removal === 'refused'
    ? `Removed the account, but Orca left ${home} in place because it couldn't confirm that folder belongs to this account. It may hold another sign-in; don't delete anything there unless you know whose it is.`
    : `Removed the account, but Orca could not finish deleting its sign-in from ${home}. Delete auth.json there, but keep history.jsonl, sessions and archived_sessions: they may hold its only conversation copies.`

/** How removal reads a row's home: its login, and whether it provably holds none. */
export type CodexRemovalHome = {
  readFromHome: (home: string, accountId: string) => Promise<CodexAuthIdentity>
  hasNoLogin: (home: string, accountId: string) => Promise<boolean>
}

/** The login the home holds now (a WSL row's saved email can be stale); the saved one only when the
 *  home or its auth.json is provably absent. A login without a readable email refuses. */
async function codexHomeLoginForRemoval(
  home: CodexRemovalHome,
  account: CodexManagedAccount
): Promise<{ email: string; workspaceAccountId: string | null; onDisk: boolean }> {
  let identity: CodexAuthIdentity
  try {
    identity = await home.readFromHome(account.managedHomePath, account.id)
  } catch (error) {
    if (
      isDefinitiveAbsence(error) ||
      isMissingManagedCodexHome(error) ||
      // Cleanup removes the ownership marker last, so a finished one whose row outlived it fails
      // the ownership read; with no auth.json there is no login to confirm.
      (await home.hasNoLogin(account.managedHomePath, account.id))
    ) {
      return { email: account.email, workspaceAccountId: null, onDisk: false }
    }
    console.warn('[codex-accounts] Could not read the managed home before removal:', error)
    throw new Error(CODEX_HOME_UNVERIFIED_MESSAGE)
  }
  if (identity.email === null) {
    throw new Error(CODEX_LOGIN_UNIDENTIFIED_MESSAGE)
  }
  return { email: identity.email, workspaceAccountId: identity.workspaceAccountId, onDisk: true }
}

/** The confirmed login's email and, for a Codex row, its workspace ID. */
export type CodexRemovalExpected = [email?: string, workspaceAccountId?: string | null]

/** Same email, another workspace: removal would delete a login the user did not confirm. An
 *  unknown workspace on either side can't rule that out. */
function assertCodexRemovalWorkspace(
  expected: string | null | undefined,
  current: string | null
): void {
  if (!expected || !current) {
    throw new Error(CODEX_LOGIN_UNIDENTIFIED_MESSAGE)
  }
  if (expected !== current) {
    throw new Error(
      'This account is now signed in to a different workspace. Nothing was removed; check it and try again.'
    )
  }
}

/** Refuses a confirmed removal whose home now signs in another email or workspace. */
export async function assertCodexRemovalLogin(
  home: CodexRemovalHome,
  account: CodexManagedAccount,
  ...[email, workspaceAccountId]: CodexRemovalExpected
): Promise<void> {
  if (email !== undefined) {
    const login = await codexHomeLoginForRemoval(home, account)
    assertManagedAccountEmail(email, () => login.email)
    // With no login on disk, removal deletes none.
    if (login.onDisk) {
      assertCodexRemovalWorkspace(workspaceAccountId, login.workspaceAccountId)
    }
  }
}
