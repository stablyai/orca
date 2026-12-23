// Whether agy may hold a login here, read without a prompt, so Orca never starts agy where its
// keyring lookup could raise an unlock dialog.

import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { credentialFileHasContent } from '../credentials/integration-credential-file'
import {
  isKeyringFallbackActiveAt,
  readAntigravityKeyringFallback
} from './native-credential-backend'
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
  readAntigravityMacOSCredentialPresence,
  readAntigravityMacOSCredentialPresenceDetail
} from './native-macos-credentials'
import { readAntigravityLinuxCredential } from './native-linux-credentials'
import {
  hasAntigravityWindowsCredential,
  windowsCredentialTargetForSlot
} from './native-windows-credentials'
import {
  antigravityTokenFileForSlot,
  antigravityUnifiedSessionFlagPath,
  resolveActiveAntigravitySlot,
  type AntigravityCredentialSlot
} from './native-credential-slot'
import {
  isLinuxSecretToolMissingError,
  observeLinuxFallbackPresence
} from './native-linux-file-fallback'
import { publishStrandedAgyLoginFromSlots } from './agy-stranded-login'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

/** `locked`: the keyring can't be read without unlocking it, so asking agy could prompt.
 *  `timeout`: a keyring check didn't answer in time; doesn't prove it's locked, callers still avoid prompting.
 *  `keyring-tool-missing`: Linux Secret Service is unlocked, `secret-tool` is absent,
 *  and no token file confirms a login when `requireConfirmedCredentials` is set. */
export type AgyCredentialPresence =
  | 'present'
  | 'absent'
  | 'locked'
  | 'timeout'
  | 'keyring-tool-missing'

export type AgyCredentialPresenceOptions = {
  env?: NodeJS.ProcessEnv
  /** True for chat readiness probes; false for background usage polling so a stale marker never spawns agy without a stored login. */
  trustKeyringFallbackMarker?: boolean
  /** Require a confirmed stored credential; report `keyring-tool-missing` when Linux `secret-tool` is missing and no token file exists. */
  requireConfirmedCredentials?: boolean
  /** Reports the active credential slot (and whether file storage bypassed the keyring) once readable. */
  onSlot?: (slot: AntigravityCredentialSlot, keyringBypassed: boolean) => void
  /** Allow the extended macOS osascript teardown window for read-only usage checks; delayed results skip stranded-login retirement. */
  allowDelayedMacOSUnlock?: boolean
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

export const KEYRING_MARKER = join('cache', 'antigravity-keyring-unavailable')

type KeyringLockProbe = { locked: boolean; modifiedAtMs: number | null }
const keyringLockedInFlight = new Map<AntigravityCredentialSlot, Promise<KeyringLockProbe>>()

function probeMacOSKeychainLockForSlot(slot: AntigravityCredentialSlot): Promise<KeyringLockProbe> {
  const existing = keyringLockedInFlight.get(slot)
  if (existing) {
    return existing
  }
  const probe: Promise<KeyringLockProbe> = readAntigravityMacOSCredentialPresenceDetail(
    macosCredentialTargetForSlot(slot)
  )
    .then(({ presence, modifiedAtMs }) => ({
      locked: presence === 'locked' || presence === 'timeout',
      modifiedAtMs
    }))
    .catch((): KeyringLockProbe => ({ locked: false, modifiedAtMs: null }))
    .finally(() => {
      if (keyringLockedInFlight.get(slot) === probe) {
        keyringLockedInFlight.delete(slot)
      }
    })
  keyringLockedInFlight.set(slot, probe)
  return probe
}

/** A chat's agy records its timeout in its own app-data folder. Keep that deadline on macOS only
 *  while the copied file login can cover the locked keychain and the keychain item did not change. */
export async function keepAgySessionKeyringFallback(
  input: {
    userHome: string
    canonicalAppDataDir: string
    platform?: NodeJS.Platform
    isGoogleLogin: boolean
    env?: NodeJS.ProcessEnv
  },
  slotDir: string
): Promise<boolean> {
  const { userHome, canonicalAppDataDir, platform = process.platform, env = process.env } = input
  if (platform !== 'darwin' || !input.isGoogleLogin) {
    return false
  }
  const marker = await lstat(join(slotDir, KEYRING_MARKER)).catch(() => null)
  if (!marker?.isFile()) {
    return false
  }
  const now = Date.now()
  if (
    !isKeyringFallbackActiveAt(marker.mtimeMs, now) ||
    (await antigravityUsesFileStoreAsync(env, platform))
  ) {
    return false
  }
  const canonical = await lstat(join(canonicalAppDataDir, KEYRING_MARKER)).catch(() => null)
  if (
    canonical?.isFile() &&
    isKeyringFallbackActiveAt(canonical.mtimeMs, now) &&
    Math.round(canonical.mtimeMs) >= Math.round(marker.mtimeMs)
  ) {
    return false
  }
  const slot = await resolveActiveAntigravitySlot({
    userHome,
    keyringBypassed: false,
    env,
    platform
  })
  if (slot === 'unreadable') {
    return false
  }
  const flag = await lstat(
    antigravityUnifiedSessionFlagPath({ userHome, keyringBypassed: false })
  ).catch(() => null)
  if (slot === 'unified' ? !flag?.isFile() || flag.mtimeMs > marker.mtimeMs : flag !== null) {
    return false
  }
  const name = antigravityTokenFileForSlot(slot)
  const [source, copy] = await Promise.all([
    lstat(join(userHome, '.gemini', 'antigravity-cli', name)).catch(() => null),
    lstat(join(slotDir, name)).catch(() => null)
  ])
  if (!copy?.isFile() || !source?.isFile() || source.mtimeMs > marker.mtimeMs) {
    return false
  }
  const probe = await probeMacOSKeychainLockForSlot(slot)
  return probe.locked && probe.modifiedAtMs !== null && probe.modifiedAtMs + 1000 <= marker.mtimeMs
}

export async function agyCredentialPresence(
  homePath: string,
  options: AgyCredentialPresenceOptions = {}
): Promise<AgyCredentialPresence> {
  const {
    env: envInput = process.env,
    trustKeyringFallbackMarker = true,
    requireConfirmedCredentials = false,
    allowDelayedMacOSUnlock = false,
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
  let slotReported = false
  const reportSlot = (resolvedSlot: AntigravityCredentialSlot) => {
    if (!slotReported) {
      slotReported = true
      options.onSlot?.(resolvedSlot, keyringBypassed)
    }
  }
  const keyringFallback = keyringBypassed ? null : await readAntigravityKeyringFallback(homePath)
  // While the fallback window is active agy reads only its token file; after expiry check the keyring again.
  if (trustKeyringFallbackMarker && keyringFallback === 'active') {
    reportSlot(slot)
    return 'present'
  }
  const tokenPath = join(homePath, '.gemini', 'antigravity-cli', antigravityTokenFileForSlot(slot))
  const tokenFile = async (): Promise<AgyCredentialPresence> => {
    if (await credentialFileHasContent(tokenPath)) {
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
    if (await credentialFileHasContent(tokenPath)) {
      return 'present'
    }
    return (await hasCrossProcessAntigravityCredentialSwitch(tokenPath, signal))
      ? 'locked'
      : 'absent'
  }
  // The same store choice agy's credential backends make, including its hour after a keyring timeout.
  if (keyringBypassed) {
    reportSlot(slot)
    return tokenFile()
  }
  if (keyringFallback === 'active') {
    if (process.platform === 'linux') {
      const fallback = await observeLinuxFallbackPresence(homePath, slot, false, env)
      reportSlot(fallback.slot)
      return fallback.status
    }
    reportSlot(slot)
    return tokenFile()
  }
  if (process.platform === 'darwin') {
    reportSlot(slot)
    const target = macosCredentialTargetForSlot(slot)
    const mac = allowDelayedMacOSUnlock
      ? await readAntigravityMacOSCredentialPresenceDetail(target, {
          signal,
          allowDelayedUnlock: true
        })
      : {
          presence: await readAntigravityMacOSCredentialPresence(target, { signal }),
          delayed: false
        }
    // When the keychain item exists in a locked keychain, agy checks it before the file store and would prompt.
    if (mac.presence !== 'absent') {
      // With the item there, a login agy left in a slot is not the only copy and mustn't come
      // back after a sign-out. Only skip retirement when presence came from a delayed unlock check.
      if (mac.presence === 'present' && !mac.delayed) {
        void strandedLoginPublished(homePath, 'present', env)
      }
      return mac.presence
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
    return (await strandedLoginPublished(homePath, 'absent', env)) ||
      (await credentialFileHasContent(tokenPath))
      ? 'present'
      : 'absent'
  }
  if (process.platform === 'win32') {
    reportSlot(slot)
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
      isLinuxSecretToolMissingError(error)
        ? requireConfirmedCredentials
          ? 'keyring-tool-missing'
          : 'present'
        : 'locked'
  )
  if (keyring === 'keyring-tool-missing' || keyring === 'tokenFile') {
    const fallback = await observeLinuxFallbackPresence(homePath, slot, false, env)
    reportSlot(fallback.slot)
    if (fallback.status === 'present' || fallback.status === 'locked') {
      return fallback.status
    }
    return keyring === 'keyring-tool-missing' ? 'keyring-tool-missing' : 'absent'
  }
  reportSlot(slot)
  return keyring
}
