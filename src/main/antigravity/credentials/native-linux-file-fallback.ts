import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import {
  antigravityTokenFileForSlot,
  antigravityUnifiedSessionFlagPath,
  probeLinuxAppDataUnifiedFlag,
  removeUnifiedSessionFlag,
  resolveActiveAntigravitySlot,
  type AntigravityActiveSlot,
  type AntigravityCredentialSlot,
  type AntigravitySlotLocation
} from './native-credential-slot'
import {
  createAntigravityFileCredentialBackend,
  readAntigravityCredentialFile
} from './native-file-credentials'
import { hasCrossProcessAntigravityCredentialSwitch } from './native-file-credential-switch-wait'
import { AntigravityKeyringToolMissingError } from './native-linux-credentials'
import { settledAntigravityTokenFilePresence } from './native-token-file-presence'

/** Distinguishes missing files (`ENOENT`/`ENOTDIR`) from unreadable I/O or permission failures. */
export const probeFilePresence = (
  path: string,
  requireContent = false
): Promise<'present' | 'absent' | 'unreadable'> =>
  stat(path).then(
    (entry) => (!requireContent || entry.size > 0 ? ('present' as const) : ('absent' as const)),
    (error: unknown) => (isDefinitiveAbsence(error) ? 'absent' : 'unreadable')
  )

/** True only when gdbus confirmed Secret Service is unlocked and secret-tool is absent. */
export const isLinuxSecretToolMissingError = (error: unknown): boolean =>
  error instanceof AntigravityKeyringToolMissingError && error.program === 'secret-tool'

/** A slot's token file login; only a missing one touches switch stages, to restore a login an
 *  interrupted switch displaced. */
export async function readFallbackTokenFile(
  appDataDir: string,
  slot: AntigravityCredentialSlot,
  recover = true
): Promise<AntigravityNativeCredential | null> {
  const path = join(appDataDir, antigravityTokenFileForSlot(slot))
  let raw = await readAntigravityCredentialFile(path)
  if (recover && raw === null) {
    if (await hasCrossProcessAntigravityCredentialSwitch(path)) {
      return createAntigravityFileCredentialBackend(path).read()
    }
    // A switch may have published between the read and the check.
    raw = await readAntigravityCredentialFile(path)
  }
  return raw === null ? null : parseAntigravityNativeCredential(raw)
}

/** Reads the app-data unified slot first on non-bypassed Linux hosts whenever the app-data
 *  unified marker is present and the unified token exists (#72761), falling back to the
 *  authoritative slot only when no unified marker is present or the unified token is absent. */
export async function readLinuxFallbackCredential(
  location: AntigravitySlotLocation,
  authoritativeSlot: AntigravityCredentialSlot,
  env: NodeJS.ProcessEnv,
  recover = true
): Promise<{ slot: AntigravityCredentialSlot; credential: AntigravityNativeCredential | null }> {
  const appDataDir = location.appDataDir ?? join(location.userHome, '.gemini', 'antigravity-cli')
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
      const unified = await readFallbackTokenFile(appDataDir, 'unified', recover)
      if (unified) {
        return { slot: 'unified', credential: unified }
      }
    }
  }
  const primary = await readFallbackTokenFile(appDataDir, authoritativeSlot, recover)
  return { slot: authoritativeSlot, credential: primary }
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
export function antigravityKeyringFallbackMarker(home: string, appDataDir?: string): string {
  return join(
    appDataDir ?? join(home, '.gemini', 'antigravity-cli'),
    'cache',
    'antigravity-keyring-unavailable'
  )
}

/** `active` while agy reads only its token file; `expired` once agy would retry the keyring. */
export async function readAntigravityKeyringFallback(
  home: string,
  appDataDir?: string
): Promise<'active' | 'expired' | null> {
  const marker = await lstat(antigravityKeyringFallbackMarker(home, appDataDir)).catch(() => null)
  if (!marker?.isFile()) {
    return null
  }
  return isKeyringFallbackActiveAt(marker.mtimeMs) ? 'active' : 'expired'
}

/** Reads the host keyring first, falling back to agy's Linux token files only when
 *  Secret Service is absent or secret-tool is missing (never swallowing locked/unknown errors). */
export async function readHostCredentialWithFallback(input: {
  location: AntigravitySlotLocation
  slot: AntigravityCredentialSlot
  fileStoreOnly: () => Promise<boolean>
  readKeyring: () => Promise<AntigravityNativeCredential | null>
  readFallbackFile: () => Promise<AntigravityNativeCredential | null>
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  recover?: boolean
  allowMissingSecretTool?: boolean
}): Promise<AntigravityNativeCredential | null> {
  const platform = input.platform ?? process.platform
  const allowMissingSecretTool = input.allowMissingSecretTool ?? true
  let secretToolMissing: unknown
  const native = (await input.fileStoreOnly())
    ? null
    : await input.readKeyring().catch((error: unknown) => {
        if (
          allowMissingSecretTool &&
          platform === 'linux' &&
          isLinuxSecretToolMissingError(error)
        ) {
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
      ? (await readLinuxFallbackCredential(input.location, input.slot, input.env, input.recover))
          .credential
      : await input.readFallbackFile()
  if (fileCred) {
    return fileCred
  }
  if (secretToolMissing) {
    throw secretToolMissing
  }
  return null
}

async function settledFallbackTokenFilePresence(
  path: string,
  signal?: AbortSignal
): Promise<'present' | 'absent' | 'locked'> {
  const observed = await probeFilePresence(path, true)
  return observed === 'absent'
    ? settledAntigravityTokenFilePresence(path, signal)
    : observed === 'present'
      ? 'present'
      : 'locked'
}

/** Linux presence fallback matching `readLinuxFallbackCredential`. */
export async function settledLinuxFallbackPresence(
  homePath: string,
  authoritativeSlot: AntigravityCredentialSlot,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<{ slot: AntigravityCredentialSlot; status: 'present' | 'absent' | 'locked' }> {
  const appDataDir = join(homePath, '.gemini', 'antigravity-cli')
  const presence = (slot: AntigravityCredentialSlot) =>
    settledFallbackTokenFilePresence(join(appDataDir, antigravityTokenFileForSlot(slot)), signal)
  if (authoritativeSlot === 'legacy') {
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
      const unified = await presence('unified')
      if (unified !== 'absent') {
        return { slot: 'unified', status: unified }
      }
    }
  }
  return { slot: authoritativeSlot, status: await presence(authoritativeSlot) }
}

async function removeOptionalUnifiedSessionFlag(flagPath: string): Promise<void> {
  try {
    await removeUnifiedSessionFlag(flagPath)
  } catch (error: unknown) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}

/** Resolves the slot accessor, flag path, legacy cleanup hook, and fallback file medium for host
 *  writes, matching Linux app-data unified fallback reads and reconciling both unified markers
 *  when publishing a switch back to legacy. */
export async function resolveHostWriteSlotAccess(
  location: AntigravitySlotLocation,
  slotted: {
    activeSlot: () => Promise<AntigravityActiveSlot>
    flagPath: string
    env: NodeJS.ProcessEnv
  },
  readLegacyKeyring: () => Promise<AntigravityNativeCredential | null>,
  platform: NodeJS.Platform = process.platform
): Promise<{
  activeSlot: () => Promise<AntigravityActiveSlot>
  flagPath: string
  removeFlag?: () => Promise<void>
  fallbackFileMedium: boolean
  guardUnifiedFile?: boolean
}> {
  if (platform === 'linux' && !location.keyringBypassed) {
    const appLocation: AntigravitySlotLocation = { ...location, keyringBypassed: true }
    const appFlagPath = antigravityUnifiedSessionFlagPath(appLocation)
    const desktopSlot = await slotted.activeSlot()
    if (desktopSlot === 'legacy' && (await readLegacyKeyring()) === null) {
      const appDataDir =
        location.appDataDir ?? join(location.userHome, '.gemini', 'antigravity-cli')
      const appFlag = await probeLinuxAppDataUnifiedFlag({
        userHome: location.userHome,
        appDataDir,
        env: slotted.env,
        platform: 'linux'
      })
      if (appFlag === 'unreadable') {
        throw new Error(
          'Orca cannot tell which Antigravity login agy uses; refresh before retrying.'
        )
      }
      if (appFlag === 'present') {
        if (await readFallbackTokenFile(appDataDir, 'unified')) {
          return {
            activeSlot: async () => {
              const desktop = await slotted.activeSlot()
              return desktop !== 'legacy'
                ? desktop
                : resolveActiveAntigravitySlot({ ...appLocation, env: slotted.env })
            },
            flagPath: appFlagPath,
            fallbackFileMedium: true
          }
        }
        return {
          activeSlot: slotted.activeSlot,
          flagPath: slotted.flagPath,
          fallbackFileMedium: false,
          guardUnifiedFile: true
        }
      }
    }
    if (desktopSlot === 'unified') {
      return {
        activeSlot: slotted.activeSlot,
        flagPath: slotted.flagPath,
        removeFlag: async () => {
          await removeOptionalUnifiedSessionFlag(appFlagPath)
          await removeUnifiedSessionFlag(slotted.flagPath)
        },
        fallbackFileMedium: false
      }
    }
  }
  return { activeSlot: slotted.activeSlot, flagPath: slotted.flagPath, fallbackFileMedium: false }
}
