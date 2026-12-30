/** Relocate overlong Unix socket paths; token, PID record and history stay under userData (#17840). */
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { access, lstat, mkdir } from 'node:fs/promises'
import { posix } from 'node:path'
import { unixSocketPathFits } from '#shared/network/unix-socket-path-limit'
import { errnoCodeOrUnknown, isFileMissing } from '#shared/errors/errno-code'
import { PRIVATE_DIR_MODE } from './daemon-private-file-modes'

// Keep the fallback path independent of user-directory length.
export const SHORT_DAEMON_SOCKET_DIR_PREFIX = '/tmp/.orca-daemon-'

/** Left in a runtime dir whose filesystem refused a socket bind, so every caller resolves the short path. */
export const SOCKET_BIND_REFUSED_MARKER = '.socket-bind-refused'

// Held in memory so resolving a socket path never touches the disk.
const refusedRuntimeDirs = new Set<string>()

/** The daemon's process writes the marker, so async callers read it before resolving a path. */
export async function loadDaemonSocketBindRefusal(runtimeDir: string): Promise<boolean> {
  try {
    await access(posix.join(runtimeDir, SOCKET_BIND_REFUSED_MARKER))
    refusedRuntimeDirs.add(runtimeDir)
  } catch (error) {
    // A network home can fail transiently; only a missing marker clears a known refusal.
    if (isFileMissing(error)) {
      refusedRuntimeDirs.delete(runtimeDir)
    }
  }
  return refusedRuntimeDirs.has(runtimeDir)
}

export function shortDaemonSocketDir(runtimeDir: string, uid: number): string {
  const runtimeHash = createHash('sha256').update(runtimeDir).digest('hex').slice(0, 12)
  return `${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/${runtimeHash}`
}

export function resolveDaemonUnixSocketPath(
  runtimeDir: string,
  socketName: string,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.()
): string {
  const preferred = posix.join(runtimeDir, socketName)
  if (
    uid === undefined ||
    (unixSocketPathFits(preferred, platform === 'darwin' ? 'darwin' : 'linux') &&
      !refusedRuntimeDirs.has(runtimeDir))
  ) {
    return preferred
  }
  return posix.join(shortDaemonSocketDir(runtimeDir, uid), socketName)
}

/** For connect calls only: Windows can't wait for a busy pipe under `\\?\pipe\`, so a hung daemon's pipe reads as missing. */
export function daemonSocketConnectPath(
  socketPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const prefix = '\\\\?\\pipe\\'
  return platform === 'win32' && socketPath.startsWith(prefix)
    ? `\\\\.\\pipe\\${socketPath.slice(prefix.length)}`
    : socketPath
}

/** Refuse untrusted directories without repairing their permissions. */
export function ensureOwnedPrivateDir(dir: string, uid: number): void {
  try {
    mkdirSync(dir, { mode: PRIVATE_DIR_MODE })
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EEXIST') {
      throw error
    }
  }
  const entry = lstatSync(dir)
  if (!entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o077) !== 0) {
    throw new Error(`${dir} is not a private directory owned by this user`)
  }
}

/** Check before connecting too: a planted listener at this predictable path could receive the hello token. */
export function ensureDaemonSocketDir(
  socketPath: string,
  uid: number | undefined = process.getuid?.()
): void {
  if (uid === undefined || !socketPath.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`)) {
    return
  }
  const runtimeDir = posix.dirname(socketPath)
  ensureOwnedPrivateDir(posix.dirname(runtimeDir), uid)
  ensureOwnedPrivateDir(runtimeDir, uid)
}

export function daemonSocketDirIsTrusted(socketPath: string): boolean {
  try {
    ensureDaemonSocketDir(socketPath)
    return true
  } catch {
    return false
  }
}

async function ensureOwnedPrivateDirAsync(dir: string, uid: number): Promise<void> {
  try {
    await mkdir(dir, { mode: PRIVATE_DIR_MODE })
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EEXIST') {
      throw error
    }
  }
  const entry = await lstat(dir)
  if (!entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o077) !== 0) {
    throw new Error(`${dir} is not a private directory owned by this user`)
  }
}

/** Async equivalent of `ensureDaemonSocketDir` that preserves underlying filesystem/ownership errors. */
export async function ensureDaemonSocketDirAsync(
  socketPath: string,
  uid: number | undefined = process.getuid?.()
): Promise<void> {
  if (uid === undefined || !socketPath.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`)) {
    return
  }
  const runtimeDir = posix.dirname(socketPath)
  await ensureOwnedPrivateDirAsync(posix.dirname(runtimeDir), uid)
  await ensureOwnedPrivateDirAsync(runtimeDir, uid)
}

/** Async equivalent of `daemonSocketDirIsTrusted` for runtime socket connects. */
export async function daemonSocketDirIsTrustedAsync(
  socketPath: string,
  uid: number | undefined = process.getuid?.()
): Promise<boolean> {
  try {
    await ensureDaemonSocketDirAsync(socketPath, uid)
    return true
  } catch {
    return false
  }
}
