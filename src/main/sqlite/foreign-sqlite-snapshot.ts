import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats
} from 'node:fs'
import { createHash } from 'node:crypto'
import { copyFileWithWindowsRetry } from '../../shared/file-write/windows-retry-file-operations'

type FileState = {
  device: bigint
  inode: bigint
  size: bigint
  modifiedAt: bigint
  changedAt: bigint
}

function fileState(stats: BigIntStats): FileState {
  return {
    device: stats.dev,
    inode: stats.ino,
    size: stats.size,
    modifiedAt: stats.mtimeNs,
    changedAt: stats.ctimeNs
  }
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

function readFileState(path: string, regularFileOnly = false): FileState | null {
  try {
    const stats = regularFileOnly
      ? lstatSync(path, { bigint: true })
      : statSync(path, { bigint: true })
    if (regularFileOnly && !stats.isFile()) {
      throw new Error('SQLite snapshot requires regular files')
    }
    return fileState(stats)
  } catch (error) {
    if (isMissingFileError(error)) {
      return null
    }
    throw error
  }
}

function sameFileState(left: FileState | null, right: FileState | null): boolean {
  if (!left || !right) {
    return left === right
  }
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.size === right.size &&
    left.modifiedAt === right.modifiedAt &&
    left.changedAt === right.changedAt
  )
}

function mayHaveCoarseWrites(state: FileState): boolean {
  const now = BigInt(Date.now()) * 1_000_000n
  return [state.modifiedAt, state.changedAt].some(
    (time) => time % 1_000_000n === 0n && now - time < 3_000_000_000n
  )
}

function removeAttemptFiles(databasePath: string): void {
  for (const suffix of ['', '-wal', '-shm'] as const) {
    try {
      unlinkSync(databasePath + suffix)
    } catch {
      /* best-effort between snapshot attempts */
    }
  }
}

function fingerprintFile(
  source: string,
  expected: FileState,
  onChunk?: (chunk: Buffer) => void
): string | null {
  const input = openSync(
    source,
    constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK)
  )
  try {
    const stats = fstatSync(input, { bigint: true })
    if (!stats.isFile() || !sameFileState(expected, fileState(stats))) {
      return null
    }
    const hash = createHash('sha256')
    let remaining = Number(expected.size)
    const buffer = Buffer.allocUnsafe(Math.min(remaining, 1024 * 1024))
    while (remaining > 0) {
      const count = readSync(input, buffer, 0, Math.min(buffer.length, remaining), null)
      if (count === 0) {
        return null
      }
      const chunk = buffer.subarray(0, count)
      hash.update(chunk)
      onChunk?.(chunk)
      remaining -= count
    }
    return sameFileState(expected, fileState(fstatSync(input, { bigint: true })))
      ? hash.digest('hex')
      : null
  } finally {
    closeSync(input)
  }
}

function copyStableAttempt(sourcePath: string, databasePath: string, maxBytes?: number): boolean {
  const bounded = maxBytes !== undefined
  const sourceWalPath = `${sourcePath}-wal`
  const sourceJournalPath = `${sourcePath}-journal`
  const databaseBefore = readFileState(sourcePath, bounded)
  const walBefore = readFileState(sourceWalPath, bounded)
  if (!databaseBefore) {
    throw new Error('SQLite snapshot source does not exist')
  }
  if (bounded) {
    if (databaseBefore.size + (walBefore?.size ?? 0n) > BigInt(maxBytes)) {
      throw new Error('SQLite snapshot exceeds its byte limit')
    }
    // A rollback transaction cannot be recovered safely from just a database and WAL copy.
    if ((readFileState(sourceJournalPath, true)?.size ?? 0n) > 0n) {
      return false
    }
    // A same-size write can share a timestamp on coarse filesystems.
    if (mayHaveCoarseWrites(databaseBefore) || (walBefore && mayHaveCoarseWrites(walBefore))) {
      return false
    }
  }
  const fingerprints = new Map<string, { state: FileState; digest: string }>()
  const copy = (source: string, destination: string, state: FileState): boolean => {
    if (bounded) {
      const output = openSync(destination, 'wx', 0o600)
      try {
        const digest = fingerprintFile(source, state, (chunk) => writeFileSync(output, chunk))
        if (!digest) {
          return false
        }
        fingerprints.set(source, { state, digest })
        return true
      } finally {
        closeSync(output)
      }
    }
    copyFileWithWindowsRetry(source, destination)
    return true
  }

  removeAttemptFiles(databasePath)
  // Retry transient Windows AV/EDR locks; thrown copy errors bypass the snapshot attempt loop.
  if (!copy(sourcePath, databasePath, databaseBefore)) {
    return false
  }

  if (walBefore) {
    try {
      // SQLite discovers WAL files only under the matching database basename.
      if (!copy(sourceWalPath, `${databasePath}-wal`, walBefore)) {
        return false
      }
    } catch (error) {
      if (isMissingFileError(error)) {
        return false
      }
      throw error
    }
  }
  // Skip the mutable SHM index; SQLite rebuilds it beside the copied WAL.

  // A writer can replace pages at the same size before file times are published.
  for (const [source, { state, digest }] of fingerprints) {
    if (fingerprintFile(source, state) !== digest) {
      return false
    }
  }
  const databaseAfter = readFileState(sourcePath, bounded)
  const walAfter = readFileState(sourceWalPath, bounded)
  if (!sameFileState(databaseBefore, databaseAfter) || !sameFileState(walBefore, walAfter)) {
    return false
  }
  if (bounded && (readFileState(sourceJournalPath, true)?.size ?? 0n) > 0n) {
    return false
  }

  const copiedDatabase = readFileState(databasePath)
  const copiedWal = readFileState(`${databasePath}-wal`)
  return (
    copiedDatabase?.size === databaseBefore.size &&
    (walBefore ? copiedWal?.size === walBefore.size : copiedWal === null)
  )
}

/** Copy an unchanged main/WAL pair into an exclusively owned directory. Call off the main thread for bounded foreign reads. */
export function copyForeignSqliteSnapshot(
  sourcePath: string,
  databasePath: string,
  options: { attempts: number; maxBytes?: number }
): boolean {
  for (let attempt = 0; attempt < options.attempts; attempt += 1) {
    if (copyStableAttempt(sourcePath, databasePath, options.maxBytes)) {
      return true
    }
  }
  return false
}
