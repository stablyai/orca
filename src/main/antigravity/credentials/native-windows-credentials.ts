import { join } from 'node:path'
import {
  loadWindowsSecurityAsync,
  type WindowsSecurityAddon
} from '#shared/secure-storage/windows-security-addon'
import {
  decodeAntigravityWindowsToken,
  parseAntigravityWindowsSnapshot,
  projectAntigravityWindowsToken
} from './native-windows-token-decode'
import {
  createAntigravityFileCredentialBackend,
  forcesAntigravityFileStore
} from './native-file-credentials'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  AntigravityCredentialWriteRefused,
  markPublishedError
} from './native-file-credential-stage'
import type { AntigravityCredentialBackend } from '../accounts/native-account-service'
import {
  antigravityKeyringAccountForSlot,
  antigravityTokenFileForSlot,
  antigravityUnifiedSessionFlagPath,
  chooseAntigravitySlotMedium,
  fileSlotMedium,
  resolveActiveAntigravitySlot,
  writeSlottedAntigravityCredential,
  type AntigravityCredentialSlot,
  type AntigravitySlotMedium
} from './native-credential-slot'

/** agy's Credential Manager target and user for one login slot. */
export function windowsCredentialTargetForSlot(slot: AntigravityCredentialSlot) {
  const user = antigravityKeyringAccountForSlot(slot)
  return { target: `gemini:${user}`, user }
}
const nativeTarget = windowsCredentialTargetForSlot('legacy').target

export function getAntigravityWindowsHome(env: NodeJS.ProcessEnv): string {
  const home = Object.entries(env).find(([key]) => key.toUpperCase() === 'USERPROFILE')?.[1]
  if (!home) {
    throw new Error('Antigravity requires USERPROFILE to locate its Windows credentials.')
  }
  return home
}

async function security() {
  const loaded = await loadWindowsSecurityAsync()
  if ('error' in loaded) {
    throw new Error('The Antigravity Windows credential store is unavailable.')
  }
  return loaded.addon
}

class NativeCredentialReadFailure extends Error {
  constructor(readonly win32Code: number) {
    super('The Antigravity Windows credential store could not be read.')
  }
}

async function readNativeBytes(target: string): Promise<Uint8Array | null> {
  return readNativeBytesWith(await security(), target)
}

/** Whether Credential Manager holds agy's login; loads the addon without blocking, never prompts. */
export async function hasAntigravityWindowsCredential(target = nativeTarget): Promise<boolean> {
  return (await readNativeBytes(target)) !== null
}

function readNativeBytesWith(
  addon: Pick<WindowsSecurityAddon, 'readGenericCredential'>,
  target: string
): Uint8Array | null {
  let bytes: Uint8Array | null
  try {
    bytes = addon.readGenericCredential(target)
  } catch (error) {
    if (
      error instanceof Error &&
      'syscall' in error &&
      error.syscall === 'CredReadW' &&
      'win32Code' in error &&
      typeof error.win32Code === 'number' &&
      Number.isInteger(error.win32Code) &&
      error.win32Code > 0
    ) {
      if (error.win32Code === 1168) {
        return null
      }
      throw new NativeCredentialReadFailure(error.win32Code)
    }
    throw new Error('The Antigravity Windows credential store could not be read.')
  }
  if (bytes !== null && (!(bytes instanceof Uint8Array) || bytes.byteLength > 2560)) {
    throw new Error('The Antigravity Windows credential store could not be read.')
  }
  return bytes
}

export async function readAntigravityWindowsCredential(target = nativeTarget) {
  const bytes = await readNativeBytes(target)
  return bytes === null ? null : projectAntigravityWindowsToken(bytes)
}

export function isAntigravityWindowsFileHost(env: NodeJS.ProcessEnv): boolean {
  return forcesAntigravityFileStore(env, 'win32')
}

function compareAndWriteNativeWith(
  addon: Pick<WindowsSecurityAddon, 'compareAndWriteGenericCredential' | 'hasNativeExport'>,
  contents: string,
  expected: string | null,
  { target, user }: ReturnType<typeof windowsCredentialTargetForSlot>,
  beforeWrite?: () => void
): void {
  const bytes = Buffer.from(contents, 'utf8')
  if (bytes.length > 2560) {
    throw new Error('Antigravity credentials exceed the Windows credential size limit.')
  }
  const expectedBytes = expected === null ? null : Buffer.from(expected, 'utf8')
  if (expectedBytes !== null && expectedBytes.length > 2560) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  // Never fall back to blind writeGenericCredential if a stale addon lacks the CAS export.
  if (!addon.hasNativeExport('compareAndWriteGenericCredential')) {
    throw new Error('The Antigravity Windows credential store could not be updated safely.', {
      cause: new Error('windows-security addon is missing compareAndWriteGenericCredential')
    })
  }
  beforeWrite?.()
  let wrote: boolean
  try {
    wrote = addon.compareAndWriteGenericCredential(target, user, bytes, expectedBytes)
  } catch (error) {
    throw new AntigravityCredentialWriteRefused(
      'The Antigravity Windows credential store could not be updated.',
      { cause: error }
    )
  }
  if (!wrote) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
}

export function createAntigravityWindowsCredentialBackend(
  home: string,
  isFileHost = isAntigravityWindowsFileHost
): AntigravityCredentialBackend {
  const appDataDir = join(home, '.gemini', 'antigravity-cli')
  const fileFor = (slot: AntigravityCredentialSlot) =>
    createAntigravityFileCredentialBackend(
      join(appDataDir, antigravityTokenFileForSlot(slot)),
      parseAntigravityWindowsSnapshot
    )
  const files = { legacy: fileFor('legacy'), unified: fileFor('unified') }
  const location = () => ({ userHome: home, appDataDir, keyringBypassed: isFileHost(process.env) })
  const activeSlot = () =>
    resolveActiveAntigravitySlot({ ...location(), env: process.env, platform: 'win32' })
  function readNativeEffective(
    addon: Pick<WindowsSecurityAddon, 'readGenericCredential'>,
    slot: AntigravityCredentialSlot
  ) {
    let nativeError: unknown
    try {
      const bytes = readNativeBytesWith(addon, windowsCredentialTargetForSlot(slot).target)
      if (bytes !== null) {
        const decoded = decodeAntigravityWindowsToken(bytes)
        if (decoded) {
          return {
            ok: true as const,
            current: projectAntigravityWindowsToken(bytes, decoded),
            file: false as const
          }
        }
        nativeError = new Error('The Antigravity Windows credential store could not be decoded.')
      }
    } catch (error) {
      if (!(error instanceof NativeCredentialReadFailure)) {
        throw error
      }
      nativeError = error
    }
    return { ok: false as const, nativeError }
  }
  async function effectiveWith(
    slot: AntigravityCredentialSlot,
    addon?: Pick<WindowsSecurityAddon, 'readGenericCredential'>,
    fileHost = isFileHost(process.env)
  ) {
    if (fileHost) {
      return { current: await files[slot].read(), file: true }
    }
    const native = readNativeEffective(addon ?? (await security()), slot)
    if (native.ok) {
      return { current: native.current, file: false }
    }
    const current = await files[slot].read()
    if (!current && native.nativeError) {
      throw native.nativeError
    }
    return { current, file: current !== null }
  }
  async function writeSameSlot(
    slot: AntigravityCredentialSlot,
    contents: string,
    expected: string | null,
    beforeWrite?: () => void
  ) {
    const fileHost = isFileHost(process.env)
    const addon = fileHost ? undefined : await security()
    const route = await effectiveWith(slot, addon, fileHost)
    if ((route.current?.contents ?? null) !== expected) {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    if (route.file || !addon) {
      await files[slot].write(contents, expected, beforeWrite)
    } else {
      const target = windowsCredentialTargetForSlot(slot)
      compareAndWriteNativeWith(addon, contents, expected, target, beforeWrite)
    }
    try {
      if ((await effectiveWith(slot, addon, fileHost)).current?.contents !== contents) {
        throw new Error('The Antigravity Windows credential update could not be verified.')
      }
    } catch (error) {
      throw markPublishedError(error)
    }
  }
  const read = async () => {
    const slot = await activeSlot()
    if (slot === 'unreadable') {
      throw new Error('The Antigravity Windows credential store could not be read.')
    }
    return (await effectiveWith(slot)).current
  }
  return {
    automaticSelection: () => Promise.resolve(true),
    parse: parseAntigravityWindowsSnapshot,
    read,
    async write(contents, expected, beforeWrite) {
      parseAntigravityWindowsSnapshot(contents)
      const fileHost = isFileHost(process.env)
      const addon = fileHost ? undefined : await security()
      let sourceSlot: AntigravityCredentialSlot | undefined
      let targetBaseline: { current: string | null } | { error: unknown } | undefined
      const verifySource = async () => {
        if (
          sourceSlot &&
          ((await effectiveWith(sourceSlot, addon, fileHost)).current?.contents ?? null) !==
            expected
        ) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
      }
      await writeSlottedAntigravityCredential({
        contents,
        expected,
        beforeWrite,
        env: process.env,
        platform: 'win32',
        flagPath: antigravityUnifiedSessionFlagPath(location()),
        parse: parseAntigravityWindowsSnapshot,
        activeSlot,
        readActive: read,
        writeSameSlot,
        prepareCrossSlot: async (source, target) => {
          sourceSlot = source
          if (fileHost || !addon) {
            return
          }
          const native = readNativeEffective(addon, target)
          targetBaseline = native.ok
            ? { current: native.current.contents }
            : native.nativeError
              ? { error: native.nativeError }
              : { current: null }
        },
        async targetMedium(target, source) {
          if (fileHost || !addon) {
            return fileSlotMedium(files[target])
          }
          return chooseAntigravitySlotMedium<AntigravitySlotMedium>({
            sourceInKeyring: async () => readNativeEffective(addon, source).ok,
            targetInKeyring: async () => {
              if (!targetBaseline) {
                return false
              }
              if ('current' in targetBaseline) {
                return targetBaseline.current !== null
              }
              if (await files[target].read()) {
                return false
              }
              throw targetBaseline.error
            },
            file: fileSlotMedium(files[target]),
            keyring: {
              write: async (next) => {
                if (targetBaseline && 'error' in targetBaseline) {
                  throw targetBaseline.error
                }
                const current = targetBaseline ? targetBaseline.current : null
                compareAndWriteNativeWith(
                  addon,
                  next,
                  current,
                  windowsCredentialTargetForSlot(target)
                )
              }
            }
          })
        },
        verifyBeforeFlip: verifySource,
        verifyAfterFlip: verifySource
      })
    }
  }
}
