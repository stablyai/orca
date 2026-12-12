import { constants, type Stats } from 'node:fs'
import { cp, lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises'
import { basename, join, win32 } from 'node:path'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  openTranscriptReadStream,
  wslGatedLstat,
  wslGatedDirectoryNames
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { LOCAL_READ_OPEN_FLAGS } from '../filesystem/local-file-io/local-regular-file-read'
import { isVibeSourceFileError, VibeStoredSessionError } from './vibe-stored-session-error'

async function rethrowSnapshotCopyError(error: unknown, signal: AbortSignal): Promise<never> {
  signal.throwIfAborted()
  if (
    isVibeSourceFileError(error) &&
    error.syscall === 'copyfile' &&
    typeof error.path === 'string' &&
    'dest' in error
  ) {
    // copyfile reports both endpoints. Only a separate failed source open identifies an unreadable input.
    const source = await open(
      error.path,
      LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
    ).catch((cause: unknown) => {
      signal.throwIfAborted()
      if (isVibeSourceFileError(cause)) {
        throw new VibeStoredSessionError(cause.message, { cause })
      }
      throw cause
    })
    await source.close()
    signal.throwIfAborted()
  }
  throw error
}

/** Vibe may rebuild indexes and listing summaries even on a stored-history read. */
export async function copyVibeHistoryStore(
  directory: string,
  home: string,
  sessionId: string,
  signal: AbortSignal
): Promise<void> {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId) || basename(directory) !== sessionId) {
    throw new VibeStoredSessionError('Invalid Vibe history store identity')
  }
  const unified = join(home, 'logs', 'session', 'unified')
  const snapshot = join(unified, sessionId)
  await mkdir(unified, { recursive: true })
  let bytes = 0
  let files = 0
  const checkEntry = (stat: Stats) => {
    if (!stat.isFile() && !stat.isDirectory()) {
      throw new VibeStoredSessionError('Unsupported file in Vibe history store')
    }
    bytes += stat.isFile() ? stat.size : 0
    if (++files > 100_000 || bytes > 512 * 1024 * 1024) {
      throw new VibeStoredSessionError('Vibe conversation exceeds the passive snapshot limit')
    }
  }
  const wsl = isWslUncPath(directory)
  if (wsl || process.versions.bun) {
    let remaining = 100_000 - 1
    const copyEntry = async (source: string, dest: string): Promise<void> => {
      const stat = await wslGatedLstat(source, 'scan', signal)
      checkEntry(stat)
      if (stat.isDirectory()) {
        await mkdir(dest, { recursive: !wsl })
        const names = await wslGatedDirectoryNames(source, remaining, 'scan', signal)
        if (!names) {
          throw new VibeStoredSessionError('Vibe conversation exceeds the passive snapshot limit')
        }
        remaining -= names.length
        for (const name of names) {
          await copyEntry(wsl ? win32.join(source, name) : join(source, name), join(dest, name))
        }
      } else if (wsl) {
        const data = stat.size
          ? openTranscriptReadStream(source, { end: stat.size - 1 }, 'scan', signal)
          : Buffer.alloc(0)
        await writeFile(dest, data, { mode: 0o600, flag: 'wx', signal })
      } else {
        await cp(source, dest, { verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE }).catch(
          (error: unknown) => rethrowSnapshotCopyError(error, signal)
        )
      }
      const after = await wslGatedLstat(source, 'scan', signal)
      if (
        after.dev !== stat.dev ||
        after.ino !== stat.ino ||
        after.mode !== stat.mode ||
        after.ctimeMs !== stat.ctimeMs
      ) {
        throw new VibeStoredSessionError('Vibe history store changed during snapshot')
      }
    }
    await copyEntry(directory, snapshot).catch((error: unknown) => {
      signal.throwIfAborted()
      throw error
    })
  } else {
    await cp(directory, snapshot, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter: async (path) => {
        signal.throwIfAborted()
        checkEntry(await lstat(path))
        return true
      }
    }).catch((error: unknown) => rethrowSnapshotCopyError(error, signal))
  }
  // Check the private copy after cloning so a concurrent source rename cannot introduce a link.
  if (!(await lstat(snapshot)).isDirectory()) {
    throw new VibeStoredSessionError('Invalid copied Vibe history directory')
  }
  const entries = await readdir(snapshot, { recursive: true, withFileTypes: true })
  signal.throwIfAborted()
  if (entries.some((entry) => !entry.isDirectory() && !entry.isFile())) {
    throw new VibeStoredSessionError('Unsupported file in copied Vibe history store')
  }
}
