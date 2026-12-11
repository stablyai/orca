import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { copyFileWithWindowsRetry } from '../../../shared/file-write/windows-retry-file-operations'

const HISTORY_SNAPSHOT_PREFIX = 'orca-history-import-'
const STALE_SNAPSHOT_MS = 10 * 60_000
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

function sweepStaleHistorySnapshots(): void {
  const cutoff = Date.now() - STALE_SNAPSHOT_MS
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

function copyFileCoWOrStandard(sourcePath: string, targetPath: string): void {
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
    const info = statSync(path, { bigint: true })
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  } catch (err) {
    if (readErrorCode(err) === 'ENOENT') {
      return null
    }
    throw err
  }
}

function hasHotRollbackJournal(path: string): boolean {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch (err) {
    if (readErrorCode(err) === 'ENOENT') {
      return false
    }
    throw err
  }
  try {
    const header = Buffer.alloc(ROLLBACK_JOURNAL_MAGIC.length)
    const bytesRead = readSync(fd, header, 0, header.length, 0)
    return bytesRead === header.length && header.equals(ROLLBACK_JOURNAL_MAGIC)
  } finally {
    closeSync(fd)
  }
}

export function createHistorySnapshot(sourcePath: string): {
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
      if (hasHotRollbackJournal(journalPath)) {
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
      copyFileCoWOrStandard(sourcePath, databasePath)
      if (walBefore) {
        try {
          copyFileCoWOrStandard(walPath, `${databasePath}-wal`)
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
        !hasHotRollbackJournal(journalPath)
      ) {
        keep = true
        return {
          databasePath,
          cleanup: () =>
            rmSync(snapshotDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        }
      }
    }
    const changed = new Error('History database changed while creating a snapshot')
    changed.name = 'HistorySnapshotChangedError'
    throw changed
  } finally {
    if (!keep) {
      rmSync(snapshotDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  }
}
