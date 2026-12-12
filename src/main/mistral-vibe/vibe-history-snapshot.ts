import type { Stats } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join, win32 } from 'node:path'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  openTranscriptReadStream,
  wslGatedLstat,
  wslGatedDirectoryNames
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { NOT_PINNED_REGULAR_FILE } from '../native-chat/transcript-filesystem/process/pinned-regular-file'
import { isVibeSourceFileError, VibeStoredSessionError } from './vibe-stored-session-error'

function sourceError(error: unknown): never {
  if (
    isVibeSourceFileError(error) ||
    (error instanceof Error && 'code' in error && error.code === NOT_PINNED_REGULAR_FILE)
  ) {
    throw new VibeStoredSessionError(error.message, { cause: error })
  }
  throw error
}

async function* snapshotBytes(path: string, stat: Stats, signal: AbortSignal) {
  let bytes = 0
  try {
    for await (const chunk of openTranscriptReadStream(
      path,
      { end: stat.size - 1, regularFile: true },
      'scan',
      signal
    )) {
      if (!Buffer.isBuffer(chunk)) {
        throw new TypeError('Invalid Vibe history file bytes')
      }
      bytes += chunk.byteLength
      yield chunk
    }
  } catch (error) {
    sourceError(error)
  }
  if (bytes !== stat.size) {
    throw new VibeStoredSessionError('Vibe history store changed during snapshot')
  }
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
  await mkdir(unified, { recursive: true, mode: 0o700 })
  let remainingEntries = 100_000 - 1
  let remainingBytes = 512 * 1024 * 1024
  const sourceJoin = isWslUncPath(directory) ? win32.join : join
  const copyEntry = async (source: string, dest: string): Promise<void> => {
    signal.throwIfAborted()
    const stat = await wslGatedLstat(source, 'scan', signal).catch(sourceError)
    if (source === directory && !stat.isDirectory()) {
      throw new VibeStoredSessionError('Invalid Vibe history directory')
    }
    if (stat.isDirectory()) {
      await mkdir(dest, { mode: 0o700 })
      const names = await wslGatedDirectoryNames(source, remainingEntries, 'scan', signal).catch(
        sourceError
      )
      if (!names) {
        throw new VibeStoredSessionError('Vibe conversation exceeds the passive snapshot limit')
      }
      remainingEntries -= names.length
      for (const name of names) {
        await copyEntry(sourceJoin(source, name), join(dest, name))
      }
    } else if (stat.isFile()) {
      if (stat.size > remainingBytes) {
        throw new VibeStoredSessionError('Vibe conversation exceeds the passive snapshot limit')
      }
      remainingBytes -= stat.size
      await writeFile(dest, snapshotBytes(source, stat, signal), {
        mode: 0o600,
        flag: 'wx',
        signal
      })
    } else {
      throw new VibeStoredSessionError('Unsupported file in Vibe history store')
    }
    const after = await wslGatedLstat(source, 'scan', signal).catch(sourceError)
    if (
      after.dev !== stat.dev ||
      after.ino !== stat.ino ||
      after.mode !== stat.mode ||
      after.ctimeMs !== stat.ctimeMs ||
      after.size !== stat.size
    ) {
      throw new VibeStoredSessionError('Vibe history store changed during snapshot')
    }
  }
  await copyEntry(directory, join(unified, sessionId)).catch((error: unknown) => {
    signal.throwIfAborted()
    throw error
  })
}
