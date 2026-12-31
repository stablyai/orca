import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { historyFileSignature, type BrowserHistorySource } from '../browser-history-source'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { copyFileWithWindowsRetry } from '#shared/file-write/windows-retry-file-operations'

const HISTORY_SNAPSHOT_PREFIX = 'orca-history-import-'
const STALE_SNAPSHOT_MS = 10 * 60_000
const SWEEP_INTERVAL_MS = 60_000
const SNAPSHOT_ATTEMPTS = 3
// SQLite rolls a journal back only while its header holds this magic; commit zeroes it (pager.c).
const ROLLBACK_JOURNAL_MAGIC = Buffer.from('d9d505f920a163d7', 'hex')

export function readErrorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string') {
    return err.code
  }
  return null
}

export function isHistoryLockOrBusyError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'HistorySnapshotChangedError') {
    return true
  }
  const code = readErrorCode(err)
  if (code === 'EBUSY' || code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') {
    return true
  }
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')
}

function snapshotChanged(): Error {
  const error = new Error('History database changed while creating a snapshot')
  error.name = 'HistorySnapshotChangedError'
  return error
}

let lastSweep: number | undefined

function sweepStaleHistorySnapshots(): void {
  const now = Date.now()
  if (lastSweep !== undefined && now >= lastSweep && now - lastSweep < SWEEP_INTERVAL_MS) {
    return
  }
  lastSweep = now
  const cutoff = now - STALE_SNAPSHOT_MS
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith(HISTORY_SNAPSHOT_PREFIX)) {
        continue
      }
      const fullPath = join(tmpdir(), name)
      try {
        if (statSync(fullPath).mtimeMs < cutoff) {
          rmSync(fullPath, { recursive: true, force: true })
        }
      } catch {
        /* ignore concurrent cleanup */
      }
    }
  } catch {
    /* best-effort temp cleanup */
  }
}

export const SELECTED_FILE_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)

function checkedFileSize(fd: number, expected: string | null): number {
  const info = fstatSync(fd, { bigint: true })
  if (!info.isFile() || historyFileSignature(info) !== expected) {
    throw snapshotChanged()
  }
  return Number(info.size)
}

// Folder imports must copy from the checked descriptor. A path-based copy would reopen the file.
function copySelectedFile(sourcePath: string, targetPath: string, expected: string | null): void {
  const source = openSync(sourcePath, SELECTED_FILE_FLAGS)
  try {
    let remaining = checkedFileSize(source, expected)
    const target = openSync(targetPath, 'wx', 0o600)
    try {
      const buffer = Buffer.allocUnsafe(512 * 1024)
      while (remaining > 0) {
        const read = readSync(source, buffer, 0, Math.min(remaining, buffer.length), null)
        if (!read) {
          throw snapshotChanged()
        }
        writeFileSync(target, buffer.subarray(0, read))
        remaining -= read
      }
      if (historyFileSignature(fstatSync(source, { bigint: true })) !== expected) {
        throw snapshotChanged()
      }
    } finally {
      closeSync(target)
    }
  } finally {
    closeSync(source)
  }
}

function copySnapshotFile(sourcePath: string, targetPath: string, expected?: string | null): void {
  if (expected !== undefined) {
    return copySelectedFile(sourcePath, targetPath, expected)
  }
  if (process.platform !== 'win32') {
    try {
      // APFS/Btrfs/XFS reflink copies 100MB+ History DBs in <1ms with zero extra disk I/O.
      copyFileSync(sourcePath, targetPath, fsConstants.COPYFILE_FICLONE)
      return
    } catch {
      /* fall back to standard copy on filesystems without reflink support */
    }
  }
  copyFileWithWindowsRetry(sourcePath, targetPath)
}

function statSignature(path: string): string | null {
  try {
    return historyFileSignature(statSync(path, { bigint: true }))
  } catch (err) {
    if (readErrorCode(err) === 'ENOENT') {
      return null
    }
    throw err
  }
}

function hasHotRollbackJournal(path: string, expected?: string | null): boolean {
  let fd: number
  try {
    fd = openSync(path, expected === undefined ? 'r' : SELECTED_FILE_FLAGS)
  } catch (err) {
    if (readErrorCode(err) === 'ENOENT') {
      if (expected) {
        throw snapshotChanged()
      }
      return false
    }
    throw err
  }
  try {
    if (expected !== undefined) {
      checkedFileSize(fd, expected)
    }
    const header = Buffer.alloc(ROLLBACK_JOURNAL_MAGIC.length)
    const bytesRead = readSync(fd, header, 0, header.length, 0)
    return bytesRead === header.length && header.equals(ROLLBACK_JOURNAL_MAGIC)
  } finally {
    closeSync(fd)
  }
}

export function createHistorySnapshot(
  sourcePath: string,
  expected?: BrowserHistorySource
): {
  databasePath: string
  cleanup: () => void
} {
  sweepStaleHistorySnapshots()
  const snapshotDir = mkdtempSync(join(tmpdir(), HISTORY_SNAPSHOT_PREFIX))
  const databasePath = join(snapshotDir, basename(sourcePath) || 'History')
  let keep = false
  try {
    for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt += 1) {
      const walPath = `${sourcePath}-wal`
      const journalPath = `${sourcePath}-journal`
      if (hasHotRollbackJournal(journalPath, expected?.journal)) {
        continue
      }
      const dbBefore = statSignature(sourcePath)
      const walBefore = statSignature(walPath)
      if (!dbBefore) {
        throw Object.assign(new Error('History database not found'), { code: 'ENOENT' })
      }
      for (const suffix of ['', '-wal', '-shm'] as const) {
        try {
          rmSync(databasePath + suffix, { force: true })
        } catch {
          /* ignore */
        }
      }
      if (expected && (dbBefore !== expected.database || walBefore !== expected.wal)) {
        throw snapshotChanged()
      }
      copySnapshotFile(sourcePath, databasePath, expected?.database)
      if (walBefore) {
        try {
          copySnapshotFile(walPath, `${databasePath}-wal`, expected?.wal)
        } catch (err) {
          if (readErrorCode(err) === 'ENOENT') {
            continue
          }
          throw err
        }
      }
      if (
        dbBefore === statSignature(sourcePath) &&
        walBefore === statSignature(walPath) &&
        !hasHotRollbackJournal(journalPath, expected?.journal)
      ) {
        keep = true
        return {
          databasePath,
          cleanup: () =>
            rmSync(snapshotDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        }
      }
    }
    throw snapshotChanged()
  } finally {
    if (!keep) {
      rmSync(snapshotDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  }
}
