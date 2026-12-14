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
import {
  macosCredentialTargetForSlot,
  readAntigravityMacOSCredentialPresence
} from './native-macos-credentials'
import {
  AntigravityKeyringToolMissingError,
  readAntigravityLinuxCredential
} from './native-linux-credentials'
import {
  hasAntigravityWindowsCredential,
  windowsCredentialTargetForSlot
} from './native-windows-credentials'
import { antigravityTokenFileForSlot, resolveActiveAntigravitySlot } from './native-credential-slot'
import { publishStrandedAgyLoginFromSlots } from './agy-stranded-login'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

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
  keychainItem: 'absent' | 'present',
  env: NodeJS.ProcessEnv
): Promise<boolean> => {
  try {
    return await publishStrandedAgyLoginFromSlots(
      getProfileUserDataPath(),
      homePath,
      keychainItem,
      env
    )
  } catch {
    return false
  }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

export async function agyCredentialPresenceWithSlot(
  homePath: string,
  options: AgyCredentialPresenceOptions = {}
): Promise<{ presence: AgyCredentialPresence; unified: boolean }> {
  return { presence: await agyCredentialPresence(homePath, options), unified: false }
}

export async function agyCredentialPresence(
  homePath: string,
  options: AgyCredentialPresenceOptions = {}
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
  // Windows environment names are case-insensitive.
  const env =
    process.platform === 'win32'
      ? Object.fromEntries(
          Object.entries(envInput).map(([key, value]) => [key.toUpperCase(), value])
        )
      : envInput
  const keyringBypassed = await antigravityUsesFileStoreAsync(env)
  const slot = await resolveActiveAntigravitySlot({ userHome: homePath, keyringBypassed, env })
  if (slot === 'unreadable') {
    return 'locked'
  }
  const keyringFallback = await readAntigravityKeyringFallback(homePath)
  // After a keyring timeout agy may use either store, so the ACP readiness probe decides.
  if (trustKeyringFallbackMarker && keyringFallback) {
    return 'present'
  }
  const tokenPath = join(homePath, '.gemini', 'antigravity-cli', antigravityTokenFileForSlot(slot))
  const tokenFile = async (): Promise<AgyCredentialPresence> => {
    if (await exists(tokenPath)) {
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
    if (await exists(tokenPath)) {
      return 'present'
    }
    return (await hasCrossProcessAntigravityCredentialSwitch(tokenPath, signal))
      ? 'locked'
      : 'absent'
  }
  // The same store choice agy's credential backends make, including its hour after a keyring timeout.
  if (keyringFallback === 'active' || keyringBypassed) {
    return tokenFile()
  }
  if (process.platform === 'darwin') {
    const macPresence = await readAntigravityMacOSCredentialPresence(
      macosCredentialTargetForSlot(slot),
      { signal }
    )
    // When the keychain item exists in a locked keychain, agy checks it before the file store and would prompt.
    if (macPresence !== 'absent') {
      // With the item there, a login agy left in a slot is not the only copy and mustn't come
      // back after a sign-out. Not waited for: it changes nothing about this answer.
      if (macPresence === 'present') {
        void strandedLoginPublished(homePath, 'present', env)
      }
      return macPresence === 'timeout' ? 'locked' : macPresence
    }
    const file = await tokenFile()
    if (file !== 'absent') {
      // As with a keychain item: agy has a login every chat reads.
      if (file === 'present') {
        void strandedLoginPublished(homePath, 'present', env)
      }
      return file
    }
    // Stranded logins are legacy ones, which agy on its unified login never reads.
    if (slot === 'unified') {
      return 'absent'
    }
    // A chat's agy may have moved the login into its slot and deleted the keychain item. Read
    // again after: a check at the same moment may have been the one to publish it.
    return (await strandedLoginPublished(homePath, 'absent', env)) || (await exists(tokenPath))
      ? 'present'
      : 'absent'
  }
  if (process.platform === 'win32') {
    const found = await hasAntigravityWindowsCredential(
      windowsCredentialTargetForSlot(slot).target
    ).then(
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
  const keyring = await readAntigravityLinuxCredential({ signal, slot }).then(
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
