import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import {
  antigravityTokenFileForSlot,
  antigravityUnifiedSessionFlagPath,
  probeLinuxAppDataUnifiedFlag,
  resolveActiveAntigravitySlot,
  type AntigravityActiveSlot,
  type AntigravityCredentialSlot,
  type AntigravitySlotLocation
} from './native-credential-slot'
import { readAntigravityCredentialFile } from './native-file-credentials'
import { hasCrossProcessAntigravityCredentialSwitch } from './native-file-credential-switch-wait'
import {
  AntigravityKeyringToolMissingError,
  readAntigravityLinuxCredential
} from './native-linux-credentials'

/** Distinguishes missing files (`ENOENT`/`ENOTDIR`) from unreadable I/O or permission failures. */
export const probeFilePresence = (path: string): Promise<'present' | 'absent' | 'unreadable'> =>
  stat(path).then(
    () => 'present' as const,
    (error: unknown) => (isDefinitiveAbsence(error) ? 'absent' : 'unreadable')
  )

/** True only when gdbus confirmed Secret Service is unlocked and secret-tool is absent. */
export const isLinuxSecretToolMissingError = (error: unknown): boolean =>
  error instanceof AntigravityKeyringToolMissingError && error.program === 'secret-tool'

/** Strictly non-mutating token file read: never reconciles or renames abandoned exchange stages. */
export async function observeAntigravityTokenFile(
  appDataDir: string,
  slot: AntigravityCredentialSlot
): Promise<AntigravityNativeCredential | null> {
  const raw = await readAntigravityCredentialFile(
    join(appDataDir, antigravityTokenFileForSlot(slot))
  )
  return raw === null ? null : parseAntigravityNativeCredential(raw)
}

/** Observes the authoritative Linux file slot first; inspects the app-data unified slot only on
 *  genuine absence when a non-bypassed host fell back from Secret Service (#72761). */
export async function observeLinuxFallbackCredential(
  location: AntigravitySlotLocation,
  authoritativeSlot: AntigravityCredentialSlot,
  env: NodeJS.ProcessEnv
): Promise<{ slot: AntigravityCredentialSlot; credential: AntigravityNativeCredential | null }> {
  const appDataDir = location.appDataDir ?? join(location.userHome, '.gemini', 'antigravity-cli')
  const primary = await observeAntigravityTokenFile(appDataDir, authoritativeSlot)
  if (primary) {
    return { slot: authoritativeSlot, credential: primary }
  }
  if (!location.keyringBypassed && authoritativeSlot === 'legacy') {
    const appFlag = await probeLinuxAppDataUnifiedFlag({
      userHome: location.userHome,
      appDataDir,
      env,
      platform: 'linux'
    })
    if (appFlag === 'unreadable') {
      throw new Error('Orca cannot tell which Antigravity login agy uses; refresh before retrying.')
    }
    if (appFlag === 'present') {
      const unified = await observeAntigravityTokenFile(appDataDir, 'unified')
      if (unified) {
        return { slot: 'unified', credential: unified }
      }
    }
  }
  return { slot: authoritativeSlot, credential: null }
}

// agy keeps to its token file this long after a keyring timeout, then removes the marker and retries.
export const KEYRING_FALLBACK_MS = 60 * 60_000
// Tolerates float mtimeMs vs integer Date.now() and brief NTP jitter without pinning future-dated markers.
export const KEYRING_FALLBACK_FUTURE_SKEW_MS = 5_000

export function isKeyringFallbackActiveAt(mtimeMs: number, now = Date.now()): boolean {
  const age = now - mtimeMs
  return age >= -KEYRING_FALLBACK_FUTURE_SKEW_MS && age < KEYRING_FALLBACK_MS
}

/** agy writes this after a keyring timeout and reads only its file store until it expires. */
export function antigravityKeyringFallbackMarker(home: string): string {
  return join(home, '.gemini', 'antigravity-cli', 'cache', 'antigravity-keyring-unavailable')
}

/** `active` while agy reads only its token file; `expired` once agy would retry the keyring. */
export async function readAntigravityKeyringFallback(
  home: string
): Promise<'active' | 'expired' | null> {
  const marker = await lstat(antigravityKeyringFallbackMarker(home)).catch(() => null)
  if (!marker?.isFile()) {
    return null
  }
  return isKeyringFallbackActiveAt(marker.mtimeMs) ? 'active' : 'expired'
}

/** Reads the host keyring first, falling back to non-mutating Linux file observation only when
 *  Secret Service is absent or secret-tool is missing (never swallowing locked/unknown errors). */
export async function readHostCredentialWithFallback(input: {
  location: AntigravitySlotLocation
  slot: AntigravityCredentialSlot
  fileStoreOnly: () => Promise<boolean>
  readKeyring: () => Promise<AntigravityNativeCredential | null>
  readFallbackFile: () => Promise<AntigravityNativeCredential | null>
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}): Promise<AntigravityNativeCredential | null> {
  const platform = input.platform ?? process.platform
  let secretToolMissing: unknown
  const native = (await input.fileStoreOnly())
    ? null
    : await input.readKeyring().catch((error: unknown) => {
        if (platform === 'linux' && isLinuxSecretToolMissingError(error)) {
          secretToolMissing = error
          return null
        }
        throw error
      })
  if (native) {
    return native
  }
  const fileCred =
    platform === 'linux'
      ? (await observeLinuxFallbackCredential(input.location, input.slot, input.env)).credential
      : await input.readFallbackFile()
  if (fileCred) {
    return fileCred
  }
  if (secretToolMissing) {
    throw secretToolMissing
  }
  return null
}

/** Strictly non-mutating Linux presence fallback matching `observeLinuxFallbackCredential`. */
export async function observeLinuxFallbackPresence(
  homePath: string,
  authoritativeSlot: AntigravityCredentialSlot,
  keyringBypassed: boolean,
  env: NodeJS.ProcessEnv
): Promise<{ slot: AntigravityCredentialSlot; status: 'present' | 'absent' | 'locked' }> {
  const appDataDir = join(homePath, '.gemini', 'antigravity-cli')
  const primary = await probeFilePresence(
    join(appDataDir, antigravityTokenFileForSlot(authoritativeSlot))
  )
  if (primary !== 'absent') {
    return { slot: authoritativeSlot, status: primary === 'present' ? 'present' : 'locked' }
  }
  if (!keyringBypassed && authoritativeSlot === 'legacy') {
    const appFlag = await probeLinuxAppDataUnifiedFlag({
      userHome: homePath,
      appDataDir,
      env,
      platform: 'linux'
    })
    if (appFlag === 'unreadable') {
      return { slot: authoritativeSlot, status: 'locked' }
    }
    if (appFlag === 'present') {
      const unified = await probeFilePresence(
        join(appDataDir, antigravityTokenFileForSlot('unified'))
      )
      if (unified !== 'absent') {
        return { slot: 'unified', status: unified === 'present' ? 'present' : 'locked' }
      }
    }
  }
  return { slot: authoritativeSlot, status: 'absent' }
}

/** Resolves the slot accessor and flag path for host writes, matching Linux app-data unified
 *  fallback reads when D-Bus is present, the legacy keyring/file are absent, and the app-data
 *  unified marker + token file are active. */
export async function resolveHostWriteSlotAccess(
  location: AntigravitySlotLocation,
  slotted: {
    activeSlot: () => Promise<AntigravityActiveSlot>
    flagPath: string
    env: NodeJS.ProcessEnv
  },
  readLegacyKeyring: () => Promise<AntigravityNativeCredential | null>,
  platform: NodeJS.Platform = process.platform
): Promise<{ activeSlot: () => Promise<AntigravityActiveSlot>; flagPath: string }> {
  if (
    platform === 'linux' &&
    !location.keyringBypassed &&
    (await slotted.activeSlot()) === 'legacy' &&
    (await readLegacyKeyring()) === null &&
    (await observeLinuxFallbackCredential(location, 'legacy', slotted.env)).slot === 'unified'
  ) {
    const appLocation: AntigravitySlotLocation = { ...location, keyringBypassed: true }
    return {
      activeSlot: async () => {
        const desktop = await slotted.activeSlot()
        return desktop !== 'legacy'
          ? desktop
          : resolveActiveAntigravitySlot({ ...appLocation, env: slotted.env })
      },
      flagPath: antigravityUnifiedSessionFlagPath(appLocation)
    }
  }
  return { activeSlot: slotted.activeSlot, flagPath: slotted.flagPath }
}

/** Resolves the login slot (and whether a copied app-data folder needs the unified session flag)
 *  for `agy-login-copy.ts`, matching `observeLinuxFallbackCredential` on non-bypassed Linux hosts. */
export async function resolveAgyCopySlot(input: {
  userHome: string
  keyringBypassed: boolean
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}): Promise<{ slot: AntigravityActiveSlot; needsFlag: boolean }> {
  const { userHome, keyringBypassed, env } = input
  const platform = input.platform ?? process.platform
  const base = await resolveActiveAntigravitySlot({ userHome, keyringBypassed, env, platform })
  if (base !== 'legacy' || platform !== 'linux' || keyringBypassed) {
    return { slot: base, needsFlag: base === 'unified' && keyringBypassed }
  }
  const appDataDir = join(userHome, '.gemini', 'antigravity-cli')
  if (
    (await probeFilePresence(join(appDataDir, antigravityTokenFileForSlot('legacy')))) !== 'absent'
  ) {
    return { slot: 'legacy', needsFlag: false }
  }
  const appFlag = await probeLinuxAppDataUnifiedFlag({ userHome, appDataDir, env, platform })
  if (appFlag === 'unreadable') {
    return { slot: 'unreadable', needsFlag: false }
  }
  if (appFlag !== 'present') {
    return { slot: 'legacy', needsFlag: false }
  }
  const unifiedPath = join(appDataDir, antigravityTokenFileForSlot('unified'))
  const unifiedPresence = await probeFilePresence(unifiedPath)
  if (
    unifiedPresence === 'absent' &&
    !(await hasCrossProcessAntigravityCredentialSwitch(unifiedPath))
  ) {
    return { slot: 'legacy', needsFlag: false }
  }
  const keyringUnavailable =
    (await readAntigravityKeyringFallback(userHome)) === 'active' ||
    (await readAntigravityLinuxCredential({ slot: 'legacy' }).then(
      (cred) => cred === null,
      (error: unknown) => isLinuxSecretToolMissingError(error)
    ))
  if (!keyringUnavailable) {
    return { slot: 'legacy', needsFlag: false }
  }
  return unifiedPresence === 'unreadable'
    ? { slot: 'unreadable', needsFlag: false }
    : { slot: 'unified', needsFlag: true }
}
