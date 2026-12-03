import { existsSync, readFileSync, statSync } from 'node:fs'
import { lstat, mkdir, readFile, rm, rmdir, stat } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { bestEffortFsyncDirectory } from '../../shared/secure-storage/secure-file-async-write'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import { dirname, join } from 'node:path'
import { writeCredentialFileAtomic } from '../credentials/integration-credential-file'
import { readPrivateWindowsCredentialFile } from '../../shared/secure-storage/windows-credential-file-io'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import type { AntigravityCredentialBackend } from './native-account-service'
import { envValue } from './antigravity-chat-credential'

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
export function forcesAntigravityFileStore(
  env: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform
): boolean {
  return ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION', 'WSL_DISTRO_NAME', 'WSL_INTEROP'].some(
    (name) => Boolean(platform ? envValue(env, name, platform) : env[name])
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
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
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
async function exchangeAntigravityCredential(
  path: string,
  contents: string,
  expected: string | null,
  beforeWrite: () => void
): Promise<void> {
  const recovery = `${path}.orca-swap`
  const staged = join(recovery, 'token')
  await mkdir(recovery, { mode: 0o700 })
  let keep = false
  try {
    await stageCredentialFile(staged, contents, { durable: true })
    await bestEffortFsyncDirectory(dirname(path))
    if ((await readAntigravityCredentialFile(path)) !== expected) {
      throw new Error(CONFLICT)
    }
    beforeWrite()
    // The exchange preserves the inode actually replaced, even if a standalone login won the race.
    keep = true
    const args = ['--exchange', '--no-copy', '-T', '--', staged, path]
    const result = await runProcess({ program: '/usr/bin/mv', args, timeoutMs: 2_000 }).catch(
      () => null
    )
    const [displaced, installed] = await Promise.all(
      [staged, path].map(readAntigravityCredentialFile)
    ).finally(() => Promise.all([dirname(path), recovery].map(bestEffortFsyncDirectory)))
    const verified = result?.code === 0 && displaced === expected && installed === contents
    keep = !verified && displaced !== contents
    if (!verified) {
      throw new Error(CONFLICT)
    }
  } finally {
    if (!keep) {
      await rm(staged, { force: true })
      await rmdir(recovery)
    }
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
    ...(process.platform === 'linux' ? { automaticSelection: true } : {}),
    read: () => inCredentialFileOrder(`${path}.mutation`, read),
    async write(contents, expected, beforeWrite) {
      return inCredentialFileOrder(`${path}.mutation`, async () => {
        parseCredential(contents)
        if ((await read())?.contents !== (expected ?? undefined)) {
          throw new Error(CONFLICT)
        }
        if (beforeWrite) {
          return exchangeAntigravityCredential(path, contents, expected, beforeWrite)
        }
        try {
          await mkdir(dirname(path), { recursive: true, mode: 0o700 })
          await writeCredentialFileAtomic(path, Buffer.from(contents, 'utf8'), undefined, true)
        } catch (error) {
          if (process.platform === 'win32') {
            throw new Error(
              'Antigravity could not update its credential file privately. Check the file permissions and try again.'
            )
          }
          throw error
        }
        if ((await read())?.contents !== contents) {
          throw new Error(CONFLICT)
        }
      })
    }
  }
}
