import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  readAntigravityMacOSCredential,
  readAntigravityMacOSCredentialPresence,
  readAntigravityMacOSCredentialRevision,
  writeAntigravityMacOSCredential,
  type AntigravityKeychainRevision
} from './native-macos-credentials'
import {
  readAntigravityLinuxCredential,
  writeAntigravityLinuxCredential
} from './native-linux-credentials'
import type { AntigravityCredentialBackend } from './native-account-service'
import type { AntigravityNativeCredential } from './native-credential-codec'
import {
  createAntigravityWindowsCredentialBackend,
  getAntigravityWindowsHome
} from './native-windows-credentials'
import {
  createAntigravityFileCredentialBackend,
  isAntigravityContainerOrWslHost,
  isAntigravityFileStorageHost
} from './native-file-credentials'
import { markPublishedError } from './native-file-credential-stage'
export {
  createAntigravityFileCredentialBackend,
  isAntigravityFileStorageHost
} from './native-file-credentials'

const markerPresent = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'

function hostKeyring(): {
  read: () => Promise<AntigravityNativeCredential | null>
  write: (contents: string, beforeWrite?: () => void) => Promise<void>
  /** Only where reading the secret can raise a dialog: the Linux keyring refuses when locked. */
  revision?: () => Promise<AntigravityKeychainRevision | null>
} {
  if (process.platform === 'darwin') {
    return {
      read: () => readAntigravityMacOSCredential(),
      write: (contents, beforeWrite) =>
        writeAntigravityMacOSCredential(contents, undefined, beforeWrite),
      revision: readAntigravityMacOSCredentialRevision
    }
  }
  if (process.platform === 'linux') {
    return {
      read: readAntigravityLinuxCredential,
      write: (contents, beforeWrite) => writeAntigravityLinuxCredential(contents, beforeWrite)
    }
  }
  throw new Error('Native Antigravity account switching is not supported on this host.')
}

// agy keeps to its token file this long after a keyring timeout, then removes the marker and retries.
const KEYRING_FALLBACK_MS = 60 * 60_000

/** agy writes this after a keyring timeout and reads only its file store until it expires. */
export function antigravityKeyringFallbackMarker(home: string): string {
  return join(home, '.gemini', 'antigravity-cli', 'cache', 'antigravity-keyring-unavailable')
}

/** `active` while agy reads only its token file; `expired` once agy would retry the keyring. */
export async function readAntigravityKeyringFallback(
  home: string
): Promise<'active' | 'expired' | null> {
  const marker = await stat(antigravityKeyringFallbackMarker(home)).catch(() => null)
  if (!marker) {
    return null
  }
  return Date.now() - marker.mtimeMs < KEYRING_FALLBACK_MS ? 'active' : 'expired'
}

export function createAntigravityHostCredentialBackend(home: string): AntigravityCredentialBackend {
  if (process.platform === 'win32') {
    return createAntigravityWindowsCredentialBackend(getAntigravityWindowsHome(process.env))
  }
  const root = join(home, '.gemini', 'antigravity-cli')
  const file = createAntigravityFileCredentialBackend(join(root, 'antigravity-oauth-token'))
  if (
    isAntigravityFileStorageHost(process.env) ||
    (process.platform === 'linux' && isAntigravityContainerOrWslHost())
  ) {
    return file
  }
  const keyring = hostKeyring()
  const marker = antigravityKeyringFallbackMarker(home)
  const fileStoreOnly = async () => (await readAntigravityKeyringFallback(home)) === 'active'
  async function read() {
    return ((await fileStoreOnly()) ? null : await keyring.read()) ?? (await file.read())
  }
  const { revision } = keyring
  return {
    automaticSelection: async () => {
      if (process.platform !== 'darwin') {
        return true
      }
      const presence = await readAntigravityMacOSCredentialPresence()
      return presence === 'timeout' ? presence : presence !== 'locked'
    },
    read,
    ...(revision
      ? {
          async readWithoutPrompt() {
            const item = (await fileStoreOnly()) ? null : await revision()
            // With no keychain item agy uses its token file, which reads without a prompt.
            return item ?? { credential: await file.read() }
          }
        }
      : {}),
    async write(contents, expected, beforeWrite) {
      // agy returns to the keyring once the marker expires, so a switch saved now may not hold.
      if (await markerPresent(marker)) {
        throw new Error(
          'Antigravity has a keyring fallback marker; Orca cannot verify which credential store agy will use.'
        )
      }
      if ((await read())?.contents !== (expected ?? undefined)) {
        throw new Error(CONFLICT)
      }
      const native = await keyring.read()
      if (await markerPresent(marker)) {
        throw new Error(CONFLICT)
      }
      if (native) {
        if (native.contents !== expected) {
          throw new Error(CONFLICT)
        }
        await keyring.write(contents, beforeWrite)
      } else {
        await file.write(contents, expected, beforeWrite)
      }
      try {
        if ((await read())?.contents !== contents) {
          throw new Error(CONFLICT)
        }
      } catch (error) {
        throw markPublishedError(error)
      }
    }
  }
}
