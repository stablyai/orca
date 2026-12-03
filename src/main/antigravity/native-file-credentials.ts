import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { link, lstat, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { writeCredentialFileAtomic } from '../credentials/integration-credential-file'
import { bestEffortFsyncDirectory } from '../../shared/secure-storage/secure-file-async-write'
import { readPrivateWindowsCredentialFile } from '../../shared/secure-storage/windows-credential-file-io'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import type { AntigravityCredentialBackend } from './native-account-service'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'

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
export async function antigravityUsesFileStoreAsync(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (await isAntigravityFileStorageHostAsync(env)) {
    return true
  }
  if (process.platform !== 'linux') {
    return false
  }
  if (
    await stat(DOCKER_MARKER).then(
      () => true,
      () => false
    )
  ) {
    return true
  }
  const texts = await Promise.all(
    CONTAINER_OR_WSL_MARKERS.map(([path]) => readFile(path, 'utf8').catch(() => ''))
  )
  return CONTAINER_OR_WSL_MARKERS.some(([, pattern], index) => pattern.test(texts[index] ?? ''))
}

/** agy keeps its login in a file, not a keyring, in a remote or WSL session. */
export function forcesAntigravityFileStore(env: NodeJS.ProcessEnv): boolean {
  return ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION', 'WSL_DISTRO_NAME', 'WSL_INTEROP'].some(
    (name) => Boolean(env[name])
  )
}

/** `isAntigravityFileStorageHost` without blocking. */
export async function isAntigravityFileStorageHostAsync(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (forcesAntigravityFileStore(env)) {
    return true
  }
  return (
    process.platform === 'linux' &&
    sessionBusAddressMissing(env) &&
    stat(sessionBusSocket()).then(
      (bus) => !bus.isSocket(),
      () => true
    )
  )
}

export function isAntigravityFileStorageHost(env: NodeJS.ProcessEnv): boolean {
  return (
    forcesAntigravityFileStore(env) ||
    (process.platform === 'linux' && lacksAntigravitySessionBus(env))
  )
}

const DOCKER_MARKER = '/.dockerenv'
const CONTAINER_OR_WSL_MARKERS = [
  ['/proc/1/cgroup', /docker|containerd|kubepods/],
  ['/proc/sys/kernel/osrelease', /microsoft|wsl/i]
] as const

export function isAntigravityContainerOrWslHost(): boolean {
  if (existsSync(DOCKER_MARKER)) {
    return true
  }
  for (const [path, pattern] of CONTAINER_OR_WSL_MARKERS) {
    try {
      if (pattern.test(readFileSync(path, 'utf8'))) {
        return true
      }
    } catch {}
  }
  return false
}

function errnoCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function isUnsupportedHardLinkError(code: string | undefined): boolean {
  return (
    code === 'EXDEV' ||
    code === 'EPERM' ||
    code === 'EOPNOTSUPP' ||
    code === 'ENOTSUP' ||
    code === 'ENOSYS'
  )
}

async function writePrivateExclusive(target: string, payload: string | Buffer): Promise<boolean> {
  let handle
  try {
    handle = await open(target, 'wx', 0o600)
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') {
      return false
    }
    throw error
  }
  try {
    await handle.writeFile(payload)
    await handle.chmod(0o600)
    await handle.sync()
    return true
  } catch (error) {
    await handle.close().catch(() => {})
    handle = undefined
    await rm(target, { force: true })
    throw error
  } finally {
    await handle?.close()
  }
}

async function linkCredentialWithoutOverwrite(source: string, target: string): Promise<boolean> {
  try {
    await link(source, target)
    return true
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'EEXIST') {
      return false
    }
    if (isUnsupportedHardLinkError(code)) {
      return writePrivateExclusive(target, await readFile(source))
    }
    throw error
  }
}

async function publishPosixCredentialFile(
  path: string,
  contents: string,
  expected: string | null,
  parseCredential: (raw: string) => AntigravityNativeCredential
): Promise<void> {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const nonce = `${process.pid}.${randomBytes(8).toString('hex')}`
  const temp = `${path}.${nonce}.tmp`
  const displaced = expected === null ? null : `${path}.${nonce}.prev`
  let safeToRemoveDisplaced = true
  try {
    await writePrivateExclusive(temp, contents)
    if (displaced === null) {
      if (!(await linkCredentialWithoutOverwrite(temp, path))) {
        throw new Error(CONFLICT)
      }
      await bestEffortFsyncDirectory(dir)
      return
    }
    try {
      await rename(path, displaced)
      safeToRemoveDisplaced = false
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        throw new Error(CONFLICT)
      }
      throw error
    }
    let displacedMatchesExpected = false
    try {
      const displacedContents = await readAntigravityCredentialFile(displaced)
      displacedMatchesExpected =
        displacedContents !== null && parseCredential(displacedContents).contents === expected
    } catch {
      displacedMatchesExpected = false
    }
    // Restore an overlapping standalone agy login without clobbering an even newer publish.
    if (!displacedMatchesExpected) {
      await linkCredentialWithoutOverwrite(displaced, path)
      safeToRemoveDisplaced = true
      throw new Error(CONFLICT)
    }
    let published = false
    try {
      published = await linkCredentialWithoutOverwrite(temp, path)
      safeToRemoveDisplaced = true
    } catch (error) {
      await linkCredentialWithoutOverwrite(displaced, path).then(
        () => {
          safeToRemoveDisplaced = true
        },
        () => {}
      )
      throw error
    }
    if (!published) {
      throw new Error(CONFLICT)
    }
    await bestEffortFsyncDirectory(dir)
  } finally {
    await rm(temp, { force: true })
    if (displaced !== null && safeToRemoveDisplaced) {
      await rm(displaced, { force: true })
    }
  }
}

export async function readAntigravityCredentialFile(path: string): Promise<string | null> {
  try {
    if (process.platform === 'win32') {
      const raw = await readPrivateWindowsCredentialFile(path, 64 * 1024)
      return raw ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw) : null
    }
    let metadata
    try {
      metadata = await lstat(path)
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        return null
      }
      throw error
    }
    const stat = metadata
    if (!stat.isFile() || stat.size > 64 * 1024 || (stat.mode & 0o077) !== 0) {
      throw new Error('unsafe credential file')
    }
    return await readFile(path, 'utf8')
  } catch {
    throw new Error('The Antigravity execution-host credential file could not be read safely.')
  }
}

export function createAntigravityFileCredentialBackend(
  path: string,
  parseCredential = parseAntigravityNativeCredential
): AntigravityCredentialBackend {
  async function read() {
    try {
      const contents = await readAntigravityCredentialFile(path)
      return contents === null ? null : parseCredential(contents)
    } catch {
      throw new Error('The Antigravity execution-host credential file could not be read safely.')
    }
  }
  return {
    read: () => inCredentialFileOrder(`${path}.mutation`, read),
    async write(contents, expected) {
      return inCredentialFileOrder(`${path}.mutation`, async () => {
        parseCredential(contents)
        if ((await read())?.contents !== (expected ?? undefined)) {
          throw new Error(CONFLICT)
        }
        if (process.platform === 'win32') {
          try {
            await mkdir(dirname(path), { recursive: true, mode: 0o700 })
            await writeCredentialFileAtomic(path, Buffer.from(contents, 'utf8'), undefined, true)
          } catch {
            throw new Error(
              'Antigravity could not update its credential file privately. Check the file permissions and try again.'
            )
          }
        } else {
          await publishPosixCredentialFile(path, contents, expected, parseCredential)
        }
        if ((await read())?.contents !== contents) {
          throw new Error(CONFLICT)
        }
      })
    }
  }
}
