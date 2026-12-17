import { stat } from 'node:fs/promises'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { assertManagedAccountEmail } from '../../../shared/agent-accounts/managed-account-display-names'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { savedWslClaudeAccountHome } from '../profiles/wsl/claude-profile-wsl-paths'
import { claudeStateFileAsync, readClaudeFolderLoginAsync } from '../sign-in/claude-account-folder'

export const CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Claude folder in WSL to check who is signed in there. Nothing was removed; start the distro and try again."

/** WSL rows list their saved email, so a removal reads the folder's own login; an absent folder holds none. */
async function wslClaudeFolderEmail(account: ClaudeManagedAccount): Promise<string> {
  const home = savedWslClaudeAccountHome(account)
  const distro = account.wslDistro?.trim()
  if (!home || !distro) {
    return account.email
  }
  const readPath = toWindowsWslPath(home, distro)
  try {
    await stat(readPath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return account.email
    }
    throw new Error(CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE)
  }
  const login = await readClaudeFolderLoginAsync(await claudeStateFileAsync(readPath))
  return login?.email ?? account.email
}

/** Refuses a removal confirmed for a login the row's folder no longer holds. */
export async function assertClaudeRemovalEmail(
  expectedEmail: string | undefined,
  account: ClaudeManagedAccount,
  listedEmail: () => string
): Promise<void> {
  if (expectedEmail === undefined) {
    return
  }
  // Host rows list their folder's login; a WSL row's saved email can be stale.
  const email =
    account.managedAuthRuntime === 'wsl' ? await wslClaudeFolderEmail(account) : listedEmail()
  assertManagedAccountEmail(expectedEmail, () => email)
}
