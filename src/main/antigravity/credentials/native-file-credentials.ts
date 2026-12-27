import { constants, existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, open, readFile, stat, type FileHandle } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { inCredentialFileOrder } from '../../credentials/credential-file-io'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { readPrivateWindowsCredentialFile } from '../../../shared/secure-storage/windows-credential-file-io'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import type { AntigravityCredentialBackend } from '../accounts/native-account-service'
import { isDefaultMacOSKeychainLocked } from './macos-default-keychain-lock'
import {
  exchangeAntigravityCredential,
  supportsAntigravityCredentialExchange
} from './native-file-credential-exchange'
import { publishPosixCredentialFile } from './native-file-credential-publish'
import { reconcilePosixCredentialStage } from './native-file-credential-recovery'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  MAX_ANTIGRAVITY_CREDENTIAL_BYTES,
  RECOVERY_CONFLICT,
  decodeUtf8CredentialBytes,
  markPublishedError,
  readPrivateHandleBounded
} from './native-file-credential-stage'
import { hasCrossProcessAntigravityCredentialSwitch } from './native-file-credential-switch-wait'

const POSIX_READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const sessionBusAddressMissing = (env: NodeJS.ProcessEnv): boolean =>
  ['', 'none:', 'disabled:'].includes(env.DBUS_SESSION_BUS_ADDRESS ?? '')
const sessionBusSocket = (): string => `/run/user/${process.getuid?.()}/bus`

// Mirrors agy's Linux dbus detector: no session bus address and no per-user bus socket.
function lacksAntigravitySessionBus(env: NodeJS.ProcessEnv): boolean {
  if (!sessionBusAddressMissing(env)) {
    return false
  }
  try {
    return !statSync(sessionBusSocket()).isSocket()
  } catch {
    return true
  }
}

/** `isAntigravityFileStorageHost` and `isAntigravityContainerOrWslHost` together, read without
 *  blocking: where agy keeps its login in its token file on Linux. */
export async function antigravityUsesFileStoreAsync(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  if (await isAntigravityFileStorageHostAsync(env, platform)) {
    return true
  }
  if (platform !== 'linux') {
    return false
  }
  if (await stat(DOCKER_MARKER).catch(() => null)) {
    return true
  }
  const texts = await Promise.all(
    CONTAINER_OR_WSL_MARKERS.map(([path]) => readFile(path, 'utf8').catch(() => ''))
  )
  return CONTAINER_OR_WSL_MARKERS.some(([, pattern], index) => pattern.test(texts[index] ?? ''))
}

const FORCE_KEY = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'
const SSH_ENV_KEYS = ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION']
const WSL_ENV_KEYS = ['WSL_DISTRO_NAME', 'WSL_INTEROP']

/** `env` alone makes agy keep its login in a file, not a keyring. On macOS, SSH_* doesn't: see
 *  `antigravityStoreFollowsKeychainLock`. */
export function forcesAntigravityFileStore(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): boolean {
  const sessionKeys = platform === 'darwin' ? WSL_ENV_KEYS : [...SSH_ENV_KEYS, ...WSL_ENV_KEYS]
  // agy 1.5.23 accepts only `1` or `true` in any case for AGY_CLI_FORCE_FILE_TOKEN_STORAGE.
  const forces = (key: string, value = ''): boolean =>
    key === FORCE_KEY ? /^(?:1|true)$/i.test(value) : value !== '' && sessionKeys.includes(key)
  return platform === 'win32'
    ? Object.entries(env).some(([key, value]) => forces(key.toUpperCase(), value))
    : [FORCE_KEY, ...sessionKeys].some((key) => forces(key, env[key]))
}

/** Under SSH_* on macOS, agy uses the keychain while it is unlocked and its token file otherwise. */
export const antigravityStoreFollowsKeychainLock = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): boolean =>
  platform === 'darwin' &&
  SSH_ENV_KEYS.some((name) => Boolean(env[name])) &&
  !forcesAntigravityFileStore(env, platform)

/** `isAntigravityFileStorageHost` without blocking, plus the macOS keychain's lock state. */
export async function isAntigravityFileStorageHostAsync(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  return (
    forcesAntigravityFileStore(env, platform) ||
    (antigravityStoreFollowsKeychainLock(env, platform) && isDefaultMacOSKeychainLocked()) ||
    (platform === 'linux' &&
      sessionBusAddressMissing(env) &&
      stat(sessionBusSocket()).then(
        (bus) => !bus.isSocket(),
        () => true
      ))
  )
}

/** Not for a host where `antigravityStoreFollowsKeychainLock`. */
export function isAntigravityFileStorageHost(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): boolean {
  return (
    forcesAntigravityFileStore(env, platform) ||
    (platform === 'linux' && lacksAntigravitySessionBus(env))
  )
}

const DOCKER_MARKER = '/.dockerenv'
const CONTAINER_OR_WSL_MARKERS = [
  ['/proc/1/cgroup', /docker|containerd|kubepods/],
  ['/proc/sys/kernel/osrelease', /microsoft|wsl/i]
] as const

export function isAntigravityContainerOrWslHost(): boolean {
  return (
    existsSync(DOCKER_MARKER) ||
    CONTAINER_OR_WSL_MARKERS.some(([path, pattern]) => {
      try {
        return pattern.test(readFileSync(path, 'utf8'))
      } catch {
        return false
      }
    })
  )
}

async function readPrivatePosixCredentialFile(path: string): Promise<string | null> {
  let handle: FileHandle | undefined
  try {
    handle = await open(path, POSIX_READ_FLAGS)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
  try {
    const metadata = await handle.stat()
    if (
      !metadata.isFile() ||
      metadata.size > MAX_ANTIGRAVITY_CREDENTIAL_BYTES ||
      (metadata.mode & 0o077) !== 0
    ) {
      throw new Error('unsafe credential file')
    }
    const bytes = await readPrivateHandleBounded(handle, metadata.size)
    return bytes.length ? decodeUtf8CredentialBytes(bytes) : null
  } finally {
    await handle.close()
  }
}

export async function readAntigravityCredentialFile(path: string): Promise<string | null> {
  try {
    if (process.platform === 'win32') {
      const raw = await readPrivateWindowsCredentialFile(path, MAX_ANTIGRAVITY_CREDENTIAL_BYTES)
      return raw?.length ? decodeUtf8CredentialBytes(raw) : null
    }
    return await readPrivatePosixCredentialFile(path)
  } catch {
    throw new Error('The Antigravity execution-host credential file could not be read safely.')
  }
}

type AbandonedRecoveryResult =
  | { status: 'reconciled'; contents: string | null }
  | { status: 'locked' | 'failed' }

const abandonedRecoveryInFlight = new Map<string, Promise<AbandonedRecoveryResult>>()

/** Coalesced non-blocking abandoned-switch recovery for POSIX launch paths; returns recovered bytes when restored. */
export function reconcileAbandonedAntigravityCredentialSwitch(
  path: string
): Promise<AbandonedRecoveryResult> {
  if (process.platform === 'win32') {
    return Promise.resolve({ status: 'reconciled', contents: null })
  }
  const key = resolve(path)
  const existing = abandonedRecoveryInFlight.get(key)
  if (existing) {
    return existing
  }
  const run = (async (): Promise<AbandonedRecoveryResult> => {
    try {
      const result = await reconcilePosixCredentialStage(
        path,
        false,
        readPrivatePosixCredentialFile,
        parseAntigravityNativeCredential,
        { maxAttempts: 0 }
      )
      return {
        status: 'reconciled',
        contents: result.reconciled ? (result.credential?.contents ?? null) : null
      }
    } catch (error) {
      return { status: errnoCodeOrUnknown(error) === 'ELOCKED' ? 'locked' : 'failed' }
    }
  })().finally(() => {
    if (abandonedRecoveryInFlight.get(key) === run) {
      abandonedRecoveryInFlight.delete(key)
    }
  })
  abandonedRecoveryInFlight.set(key, run)
  return run
}

export function createAntigravityFileCredentialBackend(
  path: string,
  parseCredential = parseAntigravityNativeCredential
): AntigravityCredentialBackend {
  const readError = 'The Antigravity execution-host credential file could not be read safely.'
  const readDirect = async () => {
    const contents = await readAntigravityCredentialFile(path)
    return contents === null ? null : parseCredential(contents)
  }
  async function readForOperation(expectedForFastConflict?: string | null) {
    let first
    try {
      first = await readDirect()
    } catch {
      if (
        process.platform !== 'win32' &&
        (await hasCrossProcessAntigravityCredentialSwitch(path))
      ) {
        throw new Error(RECOVERY_CONFLICT)
      }
      throw new Error(readError)
    }
    if (process.platform === 'win32') {
      return first
    }
    if (expectedForFastConflict !== undefined && first !== null) {
      if (first.contents !== expectedForFastConflict) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      return first
    }
    const result = await reconcilePosixCredentialStage(
      path,
      first !== null,
      readPrivatePosixCredentialFile,
      parseCredential
    )
    if (result.reconciled) {
      return result.credential
    }
    if (first === null && result.stageExists) {
      return readDirect().catch(() => {
        throw new Error(readError)
      })
    }
    return first
  }
  return {
    automaticSelection: async () => true,
    read: () => inCredentialFileOrder(`${path}.mutation`, () => readForOperation()),
    write: (contents, expected, beforeWrite) =>
      inCredentialFileOrder(`${path}.mutation`, async () => {
        parseCredential(contents)
        if ((await readForOperation(expected))?.contents !== (expected ?? undefined)) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        if (
          beforeWrite &&
          expected !== null &&
          process.platform === 'linux' &&
          (await supportsAntigravityCredentialExchange())
        ) {
          return exchangeAntigravityCredential(
            path,
            contents,
            expected,
            beforeWrite,
            readAntigravityCredentialFile
          )
        }
        if (process.platform === 'win32') {
          const failWin = () => {
            throw new Error(
              'Antigravity could not update its credential file privately. Check the file permissions and try again.'
            )
          }
          await mkdir(dirname(path), { recursive: true, mode: 0o700 }).catch(failWin)
          beforeWrite?.()
          await writeCredentialFileAtomic(
            path,
            Buffer.from(contents, 'utf8'),
            undefined,
            true
          ).catch(failWin)
        } else {
          await publishPosixCredentialFile(
            path,
            contents,
            expected,
            readPrivatePosixCredentialFile,
            parseCredential,
            beforeWrite
          )
        }
        try {
          if ((await readDirect())?.contents !== contents) {
            throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
          }
        } catch (error) {
          throw markPublishedError(error)
        }
      })
  }
}
