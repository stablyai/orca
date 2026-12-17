import { stat } from 'node:fs/promises'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { assertManagedAccountEmail } from '../../../shared/agent-accounts/managed-account-display-names'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { getWslHomeAsync } from '../../wsl/discovery/wsl-home-probe'
import {
  savedWslClaudeAccountHome,
  wslClaudeProfile
} from '../profiles/wsl/claude-profile-wsl-paths'
import { claudeStateFileAsync, claudeStateLogin } from '../sign-in/claude-account-folder'
import { readClaudeStateObjectAsync } from '../sign-in/claude-state-login'

export const CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Claude folder in WSL to check who is signed in there. Nothing was removed; start the distro and try again."
const CLAUDE_WSL_FOLDER_MOVED_MESSAGE =
  "This account's Claude folder in WSL is not where Orca would delete it now, so removing it could leave its sign-in behind. Nothing was removed."
const CLAUDE_FOLDER_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Claude folder to check who is signed in there. Nothing was removed; try again."

/** The login the folder holds now; the saved email when its login is provably absent; null when the folder is. */
async function claudeFolderEmail(
  folder: string,
  savedEmail: string,
  unverified: string
): Promise<string | null> {
  try {
    await stat(folder)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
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

/** Cleanup re-derives the folder from the distro's current home; it must be the one just checked. */
async function assertWslCleanupTarget(home: string, distro: string, accountId: string) {
  const guestHome = parseWslUncPath((await getWslHomeAsync(distro)) ?? '')?.linuxPath
  if (!guestHome?.startsWith('/')) {
    throw new Error(CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE)
  }
  if (wslClaudeProfile(guestHome, distro, accountId).profile.home !== home) {
    throw new Error(CLAUDE_WSL_FOLDER_MOVED_MESSAGE)
  }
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
    email =
      (await claudeFolderEmail(hostHome, account.email, CLAUDE_FOLDER_UNVERIFIED_MESSAGE)) ??
      account.email
  } else {
    // A WSL row lists its saved email, which can be stale.
    const home = savedWslClaudeAccountHome(account)
    const distro = account.wslDistro?.trim()
    if (home && distro) {
      const held = await claudeFolderEmail(
        toWindowsWslPath(home, distro),
        account.email,
        CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE
      )
      if (held !== null) {
        await assertWslCleanupTarget(home, distro, account.id)
      }
      email = held ?? account.email
    }
  }
  assertManagedAccountEmail(expectedEmail, () => email)
}
