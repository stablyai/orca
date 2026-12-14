// Whether agy may hold a login here, read without a prompt, so Orca never starts agy where its
// keyring lookup could raise an unlock dialog.

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readAntigravityKeyringFallback } from './native-credential-backend'
import {
  antigravityUsesFileStoreAsync,
  reconcileAbandonedAntigravityCredentialSwitch
} from './native-file-credentials'
import {
  hasCrossProcessAntigravityCredentialSwitch,
  waitForAntigravityCredentialSwitchSettlement
} from './native-file-credential-switch-wait'
import { readAntigravityMacOSCredentialPresence } from './native-macos-credentials'
import {
  AntigravityKeyringToolMissingError,
  readAntigravityLinuxCredential
} from './native-linux-credentials'
import { hasAntigravityWindowsCredential } from './native-windows-credentials'
import { publishStrandedAgyLoginFromSlots } from './agy-stranded-login'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { AGY_UNIFIED_KEYCHAIN_TARGET, AGY_UNIFIED_SESSION_FLAG } from './agy-unified-session'
import {
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE,
  antigravityUnifiedLoginEnabled
} from './native-credential-slot'

/** `locked`: the keyring can't be read without unlocking it, or Orca can't tell, so asking agy
 *  could prompt. `keyring-tool-missing`: Linux Secret Service is unlocked, `secret-tool` is absent,
 *  and no token file confirms a login when `requireConfirmedCredentials` is set. */
export type AgyCredentialPresence = 'present' | 'absent' | 'locked' | 'keyring-tool-missing'

export type AgyCredentialPresenceOptions = {
  env?: NodeJS.ProcessEnv
  /** True for chat readiness probes; false for background usage polling so a stale marker never spawns agy without a stored login. */
  trustKeyringFallbackMarker?: boolean
  /** Require a confirmed stored credential; report `keyring-tool-missing` when Linux `secret-tool` is missing and no token file exists. */
  requireConfirmedCredentials?: boolean
  signal?: AbortSignal
}

// False where Orca's data folder can't be resolved.
const strandedLoginPublished = async (
  homePath: string,
  keychainItem: 'absent' | 'present'
): Promise<boolean> => {
  try {
    return await publishStrandedAgyLoginFromSlots(getProfileUserDataPath(), homePath, keychainItem)
  } catch {
    return false
  }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

export async function agyCredentialPresence(
  homePath: string,
  options: AgyCredentialPresenceOptions = {}
): Promise<AgyCredentialPresence> {
  return (await agyCredentialPresenceWithSlot(homePath, options)).presence
}

/** `unified`: the login found is the one `agy login` keeps under its own macOS keychain account,
 *  which Orca can't read, save or switch. */
export async function agyCredentialPresenceWithSlot(
  homePath: string,
  options: AgyCredentialPresenceOptions = {}
): Promise<{ presence: AgyCredentialPresence; unified: boolean }> {
  const slot = { unified: false }
  return { presence: await readPresence(homePath, options, slot), unified: slot.unified }
}

async function readPresence(
  homePath: string,
  options: AgyCredentialPresenceOptions,
  slot: { unified: boolean }
): Promise<AgyCredentialPresence> {
  const {
    env: envInput = process.env,
    trustKeyringFallbackMarker = true,
    requireConfirmedCredentials = false,
    signal
  } = options
  if (signal?.aborted) {
    return 'locked'
  }
  const keyringFallback = await readAntigravityKeyringFallback(homePath)
  // After a keyring timeout agy may use either store, so the ACP readiness probe decides.
  if (trustKeyringFallbackMarker && keyringFallback) {
    return 'present'
  }
  const tokenDir = join(homePath, '.gemini', 'antigravity-cli')
  const tokenPath = join(tokenDir, ANTIGRAVITY_LEGACY_TOKEN_FILE)
  // Newer agy on a file-store host may keep its login only as the unified token, unless
  // `AGY_UNIFIED_LOGIN=0` has it ignore that slot. Elsewhere agy keeps its unified login in the OS
  // store, so a unified file there is stale and counts for nothing (on macOS it would otherwise
  // claim the logins a chat's agy stranded in its slot).
  const unifiedPath = join(tokenDir, ANTIGRAVITY_UNIFIED_TOKEN_FILE)
  let countsUnified = false
  // The unified token counts only with its session flag, without which agy can't sign in from it.
  const hasTokenFile = async () =>
    (await exists(tokenPath)) ||
    (countsUnified &&
      (await exists(unifiedPath)) &&
      (await exists(join(tokenDir, ANTIGRAVITY_UNIFIED_SESSION_FILE))))
  const tokenFile = async (): Promise<AgyCredentialPresence> => {
    if (await hasTokenFile()) {
      return 'present'
    }
    if (process.platform === 'win32') {
      return 'absent'
    }
    const settlement = await waitForAntigravityCredentialSwitchSettlement(tokenPath, signal)
    if (settlement === 'pending') {
      const recovery = await reconcileAbandonedAntigravityCredentialSwitch(tokenPath)
      if (recovery.status !== 'reconciled' || signal?.aborted) {
        return 'locked'
      }
    } else if (settlement !== 'settled') {
      return 'locked'
    }
    if (await hasTokenFile()) {
      return 'present'
    }
    return (await hasCrossProcessAntigravityCredentialSwitch(tokenPath, signal))
      ? 'locked'
      : 'absent'
  }
  // Windows environment names are case-insensitive.
  const env =
    process.platform === 'win32'
      ? Object.fromEntries(
          Object.entries(envInput).map(([key, value]) => [key.toUpperCase(), value])
        )
      : envInput
  // The same store choice agy's credential backends make, including its hour after a keyring timeout.
  if (keyringFallback === 'active' || (await antigravityUsesFileStoreAsync(env))) {
    countsUnified = antigravityUnifiedLoginEnabled(env)
    return tokenFile()
  }
  if (process.platform === 'darwin') {
    const macPresence = await readAntigravityMacOSCredentialPresence(undefined, { signal })
    // When the keychain item exists in a locked keychain, agy checks it before the file store and would prompt.
    if (macPresence !== 'absent') {
      // With the item there, a login agy left in a slot is not the only copy and mustn't come
      // back after a sign-out. Not waited for: it changes nothing about this answer.
      if (macPresence === 'present') {
        void strandedLoginPublished(homePath, 'present')
      }
      return macPresence === 'timeout' ? 'locked' : macPresence
    }
    // A legacy token file wins over the unified login, as it does where Orca stages agy's login.
    if (
      (await exists(join(homePath, '.gemini', 'antigravity-cli', AGY_UNIFIED_SESSION_FLAG))) &&
      !(await exists(tokenPath))
    ) {
      const unified = await readAntigravityMacOSCredentialPresence(AGY_UNIFIED_KEYCHAIN_TARGET, {
        signal
      })
      if (unified !== 'absent') {
        slot.unified = unified === 'present'
        // As with the legacy item: agy has a login every chat reads.
        if (slot.unified) {
          void strandedLoginPublished(homePath, 'present')
        }
        return slot.unified ? 'present' : 'locked'
      }
    }
    const file = await tokenFile()
    if (file !== 'absent') {
      // As with a keychain item: agy has a login every chat reads.
      if (file === 'present') {
        void strandedLoginPublished(homePath, 'present')
      }
      return file
    }
    // A chat's agy may have moved the login into its slot and deleted the keychain item. Read
    // again after: a check at the same moment may have been the one to publish it.
    return (await strandedLoginPublished(homePath, 'absent')) || (await exists(tokenPath))
      ? 'present'
      : 'absent'
  }
  if (process.platform === 'win32') {
    const found = await hasAntigravityWindowsCredential().then(
      (present) => (present ? 'present' : 'absent'),
      () => 'unread' as const
    )
    const file = found === 'present' ? 'present' : await tokenFile()
    return file === 'present' ? 'present' : found === 'unread' ? 'locked' : 'absent'
  }
  // The read refuses a locked collection rather than unlocking it. Without gdbus Orca can't tell
  // whether it is locked, so it stays `locked`; secret-tool is only needed after gdbus found the
  // collection unlocked, where asking agy can't prompt (though background usage polling still needs
  // a confirmed login so signed-out hosts never launch browser OAuth).
  const keyring = await readAntigravityLinuxCredential({ signal }).then(
    (credential): AgyCredentialPresence | 'tokenFile' => (credential ? 'present' : 'tokenFile'),
    (error: unknown): AgyCredentialPresence =>
      error instanceof AntigravityKeyringToolMissingError && error.program === 'secret-tool'
        ? requireConfirmedCredentials
          ? 'keyring-tool-missing'
          : 'present'
        : 'locked'
  )
  if (keyring === 'keyring-tool-missing') {
    return (await tokenFile()) === 'present' ? 'present' : 'keyring-tool-missing'
  }
  return keyring === 'tokenFile' ? tokenFile() : keyring
}
