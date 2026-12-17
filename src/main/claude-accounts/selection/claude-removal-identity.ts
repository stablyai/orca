import { stat } from 'node:fs/promises'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { assertManagedAccountEmail } from '../../../shared/agent-accounts/managed-account-display-names'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { savedWslClaudeAccountHome } from '../profiles/wsl/claude-profile-wsl-paths'
import { claudeStateFileAsync, claudeStateLogin } from '../sign-in/claude-account-folder'
import { readClaudeStateObjectAsync } from '../sign-in/claude-state-login'

export const CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Claude folder in WSL to check who is signed in there. Nothing was removed; start the distro and try again."
const CLAUDE_FOLDER_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Claude folder to check who is signed in there. Nothing was removed; try again."

/** The login the folder holds now; the saved email only when the folder or its login is provably absent. */
async function claudeFolderEmail(
  folder: string,
  savedEmail: string,
  unverified: string
): Promise<string> {
  try {
    await stat(folder)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return savedEmail
    }
    throw new Error(unverified)
  }
  // Uncached and strict: the listing's read turns I/O failures into "no login".
  const state = await readClaudeStateObjectAsync(await claudeStateFileAsync(folder))
  if (state.kind === 'absent') {
    return savedEmail
  }
  if (state.kind === 'io-error' || state.value === null) {
    throw new Error(unverified)
  }
  return claudeStateLogin(state.value)?.email ?? savedEmail
}

/** Refuses a removal confirmed for a login the row's folder no longer holds or cannot be read. */
export async function assertClaudeRemovalEmail(
  expectedEmail: string | undefined,
  account: ClaudeManagedAccount,
  hostHome: string
): Promise<void> {
  if (expectedEmail === undefined) {
    return
  }
  let email = account.email
  if (account.managedAuthRuntime !== 'wsl') {
    email = await claudeFolderEmail(hostHome, account.email, CLAUDE_FOLDER_UNVERIFIED_MESSAGE)
  } else {
    // A WSL row lists its saved email, which can be stale.
    const home = savedWslClaudeAccountHome(account)
    const distro = account.wslDistro?.trim()
    if (home && distro) {
      email = await claudeFolderEmail(
        toWindowsWslPath(home, distro),
        account.email,
        CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE
      )
    }
  }
  assertManagedAccountEmail(expectedEmail, () => email)
}
