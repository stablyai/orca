import { stat } from 'node:fs/promises'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { assertManagedAccountEmail } from '../../../shared/agent-accounts/managed-account-display-names'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { claudeGlobalConfigCandidates } from '../../claude/configuration/claude-folder-trust-file-async'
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
  // Path resolution treats a legacy-file stat error as no legacy file, which could skip its login.
  const { legacyFile } = claudeGlobalConfigCandidates({
    env: { CLAUDE_CONFIG_DIR: folder },
    homeDir: folder,
    style: process.platform === 'win32' ? 'win32' : 'posix'
  })
  await stat(legacyFile).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw new Error(unverified)
    }
  })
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

/** The folder cleanup would delete, re-derived from the distro's current home; null when unresolvable. */
async function wslCleanupTarget(distro: string, accountId: string): Promise<string | null> {
  const guestHome = parseWslUncPath((await getWslHomeAsync(distro)) ?? '')?.linuxPath
  return guestHome?.startsWith('/')
    ? wslClaudeProfile(guestHome, distro, accountId).profile.home
    : null
}

async function wslFolderEmail(account: ClaudeManagedAccount, home: string, distro: string) {
  const held = await claudeFolderEmail(
    toWindowsWslPath(home, distro),
    account.email,
    CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE
  )
  const target = await wslCleanupTarget(distro, account.id)
  if (held !== null) {
    if (target === null) {
      throw new Error(CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE)
    }
    if (target !== home) {
      throw new Error(CLAUDE_WSL_FOLDER_MOVED_MESSAGE)
    }
    return held
  }
  // Saved folder is gone, but cleanup deletes the current home's folder: check the login there.
  // An unresolvable home makes cleanup fail before deleting anything.
  if (target === null || target === home) {
    return account.email
  }
  return (
    (await claudeFolderEmail(
      toWindowsWslPath(target, distro),
      account.email,
      CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE
    )) ?? account.email
  )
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
      email = await wslFolderEmail(account, home, distro)
    }
  }
  assertManagedAccountEmail(expectedEmail, () => email)
}
