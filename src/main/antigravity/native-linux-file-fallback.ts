import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import {
  antigravityTokenFileForSlot,
  probeLinuxAppDataUnifiedFlag,
  type AntigravityCredentialSlot,
  type AntigravitySlotLocation
} from './native-credential-slot'
import { readAntigravityCredentialFile } from './native-file-credentials'
import { AntigravityKeyringToolMissingError } from './native-linux-credentials'

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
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
  if (await exists(join(appDataDir, antigravityTokenFileForSlot(authoritativeSlot)))) {
    return { slot: authoritativeSlot, status: 'present' }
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
    if (
      appFlag === 'present' &&
      (await exists(join(appDataDir, antigravityTokenFileForSlot('unified'))))
    ) {
      return { slot: 'unified', status: 'present' }
    }
  }
  return { slot: authoritativeSlot, status: 'absent' }
}
