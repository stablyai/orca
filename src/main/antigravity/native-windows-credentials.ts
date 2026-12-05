import { join } from 'node:path'
import {
  loadWindowsSecurityAsync,
  type WindowsSecurityAddon
} from '../../shared/secure-storage/windows-security-addon'
import {
  decodeAntigravityWindowsToken,
  parseAntigravityWindowsSnapshot,
  projectAntigravityWindowsToken
} from './native-windows-token-decode'
import {
  createAntigravityFileCredentialBackend,
  forcesAntigravityFileStore
} from './native-file-credentials'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT, markPublishedError } from './native-file-credential-stage'
import type { AntigravityCredentialBackend } from './native-account-service'

const nativeTarget = 'gemini:antigravity'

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

/** Codes a read can hit while agy rewrites its credential item: a denied read or a transient
 *  resource error that a moment later reads normally. Others (a missing item, a bad handle) do not. */
const TRANSIENT_READ_CODES = new Set([5, 31, 1312])
const READ_RETRY_DELAYS_MS = [40, 120]

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function readNativeBytes(target: string): Promise<Uint8Array | null> {
  return readNativeBytesRetrying(await security(), target)
}

/** Whether Credential Manager holds agy's login; loads the addon without blocking, never prompts. */
export async function hasAntigravityWindowsCredential(target = nativeTarget): Promise<boolean> {
  return (await readNativeBytes(target)) !== null
}

async function readNativeBytesRetrying(
  addon: Pick<WindowsSecurityAddon, 'readGenericCredential'>,
  target: string
): Promise<Uint8Array | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return readNativeBytesWith(addon, target)
    } catch (error) {
      if (
        attempt < READ_RETRY_DELAYS_MS.length &&
        error instanceof NativeCredentialReadFailure &&
        TRANSIENT_READ_CODES.has(error.win32Code)
      ) {
        await delay(READ_RETRY_DELAYS_MS[attempt]!)
        continue
      }
      throw error
    }
  }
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

export async function readAntigravityWindowsCredentialContents(
  target = nativeTarget
): Promise<string | null> {
  const bytes = await readNativeBytes(target)
  try {
    return bytes === null
      ? null
      : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('The Antigravity Windows credential store could not be read.')
  }
}

export async function readAntigravityWindowsCredential(target = nativeTarget) {
  const bytes = await readNativeBytes(target)
  return bytes === null ? null : projectAntigravityWindowsToken(bytes)
}

async function writeNative(contents: string, target: string) {
  const bytes = Buffer.from(contents, 'utf8')
  if (bytes.length > 2560) {
    throw new Error('Antigravity credentials exceed the Windows credential size limit.')
  }
  const addon = await security()
  try {
    addon.writeGenericCredential(target, 'antigravity', bytes)
  } catch {
    throw new Error('The Antigravity Windows credential store could not be updated.')
  }
}

export async function writeAntigravityWindowsCredential(contents: string, target = nativeTarget) {
  parseAntigravityWindowsSnapshot(contents)
  await writeNative(contents, target)
  if ((await readAntigravityWindowsCredential(target))?.contents !== contents) {
    throw new Error('The Antigravity Windows credential update could not be verified.')
  }
}

export function isAntigravityWindowsFileHost(env: NodeJS.ProcessEnv): boolean {
  return forcesAntigravityFileStore(env, 'win32')
}

function compareAndWriteNativeWith(
  addon: Pick<WindowsSecurityAddon, 'compareAndWriteGenericCredential' | 'hasNativeExport'>,
  contents: string,
  expected: string | null,
  target: string,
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
    wrote = addon.compareAndWriteGenericCredential(target, 'antigravity', bytes, expectedBytes)
  } catch (error) {
    throw new Error('The Antigravity Windows credential store could not be updated.', {
      cause: error
    })
  }
  if (!wrote) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
}

export function createAntigravityWindowsCredentialBackend(
  home: string,
  isFileHost = isAntigravityWindowsFileHost
): AntigravityCredentialBackend {
  const file = createAntigravityFileCredentialBackend(
    join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
    parseAntigravityWindowsSnapshot
  )
  async function readNativeEffective(addon: Pick<WindowsSecurityAddon, 'readGenericCredential'>) {
    let nativeError: unknown
    try {
      const bytes = await readNativeBytesRetrying(addon, nativeTarget)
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
  async function effectiveFileFallback(nativeError: unknown) {
    const current = await file.read()
    if (!current && nativeError) {
      throw nativeError
    }
    return { current, file: current !== null }
  }
  async function effectiveWith(
    addon?: Pick<WindowsSecurityAddon, 'readGenericCredential'>,
    fileHost = isFileHost(process.env)
  ) {
    if (fileHost) {
      return { current: await file.read(), file: true }
    }
    const native = await readNativeEffective(addon ?? (await security()))
    return native.ok
      ? { current: native.current, file: false }
      : effectiveFileFallback(native.nativeError)
  }
  return {
    automaticSelection: () => Promise.resolve(true),
    parse: parseAntigravityWindowsSnapshot,
    async read() {
      return (await effectiveWith()).current
    },
    async write(contents, expected, beforeWrite) {
      parseAntigravityWindowsSnapshot(contents)
      const fileHost = isFileHost(process.env)
      let addon: Awaited<ReturnType<typeof security>> | undefined
      if (fileHost) {
        const current = await file.read()
        if ((current?.contents ?? null) !== expected) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        await file.write(contents, expected, beforeWrite)
      } else {
        addon = await security()
        const native = await readNativeEffective(addon)
        const route = native.ok
          ? { current: native.current, file: false }
          : await effectiveFileFallback(native.nativeError)
        if ((route.current?.contents ?? null) !== expected) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        if (route.file) {
          await file.write(contents, expected, beforeWrite)
        } else {
          compareAndWriteNativeWith(addon, contents, expected, nativeTarget, beforeWrite)
        }
      }
      try {
        if ((await effectiveWith(addon, fileHost)).current?.contents !== contents) {
          throw new Error('The Antigravity Windows credential update could not be verified.')
        }
      } catch (error) {
        throw markPublishedError(error)
      }
    }
  }
}
