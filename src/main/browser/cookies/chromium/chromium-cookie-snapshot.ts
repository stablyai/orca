import { mkdtempSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyFileWithWindowsRetry } from '../../../../shared/file-write/windows-retry-file-operations'

const SNAPSHOT_ATTEMPTS = 5

type FileState = {
  device: bigint
  inode: bigint
  size: bigint
  modifiedAt: bigint
  changedAt: bigint
}

export type ChromiumCookieSnapshot = {
  databasePath: string
  cleanup: () => void
}

type ChromiumCookieSnapshotOptions = {
  tempRoot?: string
  /** Copy's basename; SQLite finds the copied WAL only beside a DB of the same name. */
  fileName?: string
  deferOnRollbackJournal?: boolean
}

function removeSnapshotDirectory(path: string): void {
  // Windows may retain SQLite handles briefly after close; retry snapshot cleanup.
  rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

function readFileState(path: string): FileState | null {
  try {
    const stats = statSync(path, { bigint: true })
    return {
      device: stats.dev,
      inode: stats.ino,
      size: stats.size,
      modifiedAt: stats.mtimeNs,
      changedAt: stats.ctimeNs
    }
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

function removeAttemptFiles(databasePath: string): void {
  for (const suffix of ['', '-wal', '-shm'] as const) {
    try {
      unlinkSync(databasePath + suffix)
    } catch {
      /* best-effort between snapshot attempts */
    }
  }
}

function readImageState(path: string, deferOnRollbackJournal = false) {
  const database = readFileState(path)
  const wal = readFileState(`${path}-wal`)
  // A rollback journal may be the only record of the last committed database.
  if (deferOnRollbackJournal && readFileState(`${path}-journal`)) {
    throw new Error('Chromium cookies database has a pending rollback journal')
  }
  return { database, wal }
}

function copyStableAttempt(
  sourcePath: string,
  databasePath: string,
  options: ChromiumCookieSnapshotOptions
): boolean {
  const sourceWalPath = `${sourcePath}-wal`
  const { database: databaseBefore, wal: walBefore } = readImageState(
    sourcePath,
    options.deferOnRollbackJournal
  )
  if (!databaseBefore) {
    throw new Error('Chromium cookies database does not exist')
  }

  removeAttemptFiles(databasePath)
  // Retry transient Windows AV/EDR locks; thrown copy errors bypass the snapshot attempt loop.
  copyFileWithWindowsRetry(sourcePath, databasePath)

  if (walBefore) {
    try {
      // SQLite discovers WAL files only under the matching database basename.
      copyFileWithWindowsRetry(sourceWalPath, `${databasePath}-wal`)
    } catch (error) {
      if (isMissingFileError(error)) {
        return false
      }
      throw error
    }
  }
  // Skip the mutable SHM index; SQLite rebuilds it beside the copied WAL.

  const { database: databaseAfter, wal: walAfter } = readImageState(
    sourcePath,
    options.deferOnRollbackJournal
  )
  if (!sameFileState(databaseBefore, databaseAfter) || !sameFileState(walBefore, walAfter)) {
    return false
  }

  const { database: copiedDatabase, wal: copiedWal } = readImageState(databasePath)
  return (
    copiedDatabase?.size === databaseBefore.size &&
    (walBefore ? copiedWal?.size === walBefore.size : copiedWal === null)
  )
}

export function createChromiumCookieSnapshot(
  sourcePath: string,
  options: ChromiumCookieSnapshotOptions = {}
): ChromiumCookieSnapshot {
  const snapshotDir = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'orca-cookie-import-'))
  const databasePath = join(snapshotDir, options.fileName ?? 'Cookies')
  let keepSnapshot = false

  try {
    for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt += 1) {
      if (copyStableAttempt(sourcePath, databasePath, options)) {
        keepSnapshot = true
        return {
          databasePath,
          cleanup: () => removeSnapshotDirectory(snapshotDir)
        }
      }
    }
    throw new Error('Chromium cookies database changed while creating a snapshot')
  } finally {
    if (!keepSnapshot) {
      removeSnapshotDirectory(snapshotDir)
    }
  }
}
