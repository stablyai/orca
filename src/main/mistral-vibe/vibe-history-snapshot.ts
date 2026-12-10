import { constants } from 'node:fs'
import { cp, lstat, mkdir, open, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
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
): Promise<string> {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId) || basename(directory) !== sessionId) {
    throw new VibeStoredSessionError('Invalid Vibe history store identity')
  }
  const save = join(home, 'sessions')
  const unified = join(save, 'unified')
  const snapshot = join(unified, sessionId)
  await mkdir(unified, { recursive: true })
  let bytes = 0
  let files = 0
  await cp(directory, snapshot, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: async (path) => {
      signal.throwIfAborted()
      const stat = await lstat(path)
      if (!stat.isFile() && !stat.isDirectory()) {
        throw new VibeStoredSessionError('Unsupported file in Vibe history store')
      }
      bytes += stat.isFile() ? stat.size : 0
      if (++files > 100_000 || bytes > 512 * 1024 * 1024) {
        throw new VibeStoredSessionError('Vibe conversation exceeds the passive snapshot limit')
      }
      return true
    }
  }).catch((error: unknown) => rethrowSnapshotCopyError(error, signal))
  // Check the private copy after cloning so a concurrent source rename cannot introduce a link.
  if (!(await lstat(snapshot)).isDirectory()) {
    throw new VibeStoredSessionError('Invalid copied Vibe history directory')
  }
  const entries = await readdir(snapshot, { recursive: true, withFileTypes: true })
  signal.throwIfAborted()
  if (entries.some((entry) => !entry.isDirectory() && !entry.isFile())) {
    throw new VibeStoredSessionError('Unsupported file in copied Vibe history store')
  }
  return save
}
