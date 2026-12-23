import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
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
import { execSecurityCommand, isKeychainNotFoundError } from '../../macos-keychain/generic-password'
import { claudeConfigDirSpellings, claudeKeychainService } from '../runtime-auth/keychain'
import { claudeStateFileAsync, claudeStateLogin } from '../sign-in/claude-account-folder'
import { readClaudeStateObjectAsync } from '../sign-in/claude-state-login'

export const CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Claude folder in WSL to check who is signed in there. Nothing was removed; start the distro and try again."
const CLAUDE_WSL_FOLDER_MOVED_MESSAGE =
  "This account's Claude folder in WSL is not where Orca would delete it now, so removing it could leave its sign-in behind. Nothing was removed."
const CLAUDE_FOLDER_UNVERIFIED_MESSAGE =
  "Orca couldn't read this account's Claude folder to check who is signed in there. Nothing was removed; try again."
const CLAUDE_LOGIN_UNNAMED_MESSAGE =
  "This account still holds a Claude sign-in that doesn't say which login it is, so Orca can't confirm it is the one you chose. Nothing was removed; remove it from the desktop."

/** Whether cleanup would find a Keychain item to delete: it deletes by service under any account name. */
async function hasClaudeKeychainItems(folder: string): Promise<boolean> {
  if (process.platform !== 'darwin') {
    return false
  }
  for (const service of new Set(
    (await claudeConfigDirSpellings(folder, homedir())).map(claudeKeychainService)
  )) {
    try {
      // Attributes only: no secret is read, so no Keychain prompt.
      await execSecurityCommand(['find-generic-password', '-s', service])
      return true
    } catch (error) {
      if (!isKeychainNotFoundError(error)) {
        throw error
      }
    }
  }
  return false
}

/** Cleanup also deletes the profile's credentials file and Keychain items, which outlive its login record. */
async function assertNoClaudeCredentials(folder: string, unverified: string): Promise<void> {
  const inFile = await stat(join(folder, '.credentials.json')).then(
    () => true,
    (error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw new Error(unverified)
    }
  )
  const held =
    inFile ||
    (await hasClaudeKeychainItems(folder).catch(() => {
      throw new Error(unverified)
    }))
  if (held) {
    throw new Error(CLAUDE_LOGIN_UNNAMED_MESSAGE)
  }
}

/** The login the folder holds now; the saved email when no credentials remain; null when the folder is gone. */
async function claudeFolderEmail(
  folder: string,
  savedEmail: string,
  unverified: string
): Promise<string | null> {
  try {
    await stat(folder)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      await assertNoClaudeCredentials(folder, unverified)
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
  if (state.kind === 'io-error' || (state.kind === 'parsed' && state.value === null)) {
    throw new Error(unverified)
  }
  const email = state.kind === 'parsed' && state.value ? claudeStateLogin(state.value)?.email : null
  if (email) {
    return email
  }
  await assertNoClaudeCredentials(folder, unverified)
  return savedEmail
}

/** The folder cleanup would delete, re-derived from the distro's current home; null when unresolvable. */
async function wslCleanupTarget(distro: string, accountId: string): Promise<string | null> {
  const guestHome = parseWslUncPath((await getWslHomeAsync(distro)) ?? '')?.linuxPath
  return guestHome?.startsWith('/')
    ? wslClaudeProfile(guestHome, distro, accountId).profile.home
    : null
}

/** The login to confirm and the only WSL profile home cleanup may delete (null: none was checked). */
async function wslFolderEmail(
  account: ClaudeManagedAccount,
  home: string,
  distro: string
): Promise<{ email: string; cleanupHome: string | null }> {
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
    return { email: held, cleanupHome: home }
  }
  // Saved folder is gone, but cleanup deletes the current home's folder: check the login there.
  // An unresolved home binds cleanup to delete nothing, even if a later lookup recovers.
  if (target === null || target === home) {
    return { email: account.email, cleanupHome: target }
  }
  const email = await claudeFolderEmail(
    toWindowsWslPath(target, distro),
    account.email,
    CLAUDE_WSL_FOLDER_UNVERIFIED_MESSAGE
  )
  return { email: email ?? account.email, cleanupHome: target }
}

/** Refuses a removal confirmed for a login the row's folder no longer holds or cannot be read.
 *  Returns the WSL profile home cleanup may delete; undefined leaves cleanup unbound. */
export async function assertClaudeRemovalEmail(
  expectedEmail: string | undefined,
  account: ClaudeManagedAccount,
  hostHome: string
): Promise<string | null | undefined> {
  if (expectedEmail === undefined) {
    return undefined
  }
  let email = account.email
  let cleanupHome: string | null | undefined
  if (account.managedAuthRuntime !== 'wsl') {
    email =
      (await claudeFolderEmail(hostHome, account.email, CLAUDE_FOLDER_UNVERIFIED_MESSAGE)) ??
      account.email
  } else {
    // A WSL row lists its saved email, which can be stale.
    const home = savedWslClaudeAccountHome(account)
    const distro = account.wslDistro?.trim()
    if (home && distro) {
      ;({ email, cleanupHome } = await wslFolderEmail(account, home, distro))
    } else {
      // Unchecked: undefined would let cleanup delete the derived folder unguarded.
      cleanupHome = null
    }
  }
  assertManagedAccountEmail(expectedEmail, () => email)
  return cleanupHome
}
