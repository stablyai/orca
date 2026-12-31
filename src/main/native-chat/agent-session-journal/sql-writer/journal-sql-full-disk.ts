import { existsSync, statfsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { storageCapacityErrorCode } from '#shared/errors/storage-capacity-error'
import { isSqliteCorruptionCode } from '../../../sqlite/sqlite-read-failure'
import { journalDamageMarkPath } from '../database/journal-host-database'
import { JournalSqlBatchError } from './journal-sql-batch'
import { journalSqlFailure, type JournalSqlFailure } from '../journal-sql-failure'

const SQLITE_CANTOPEN = 14
const SQLITE_IOERR_SHMSIZE = 4874
// Far under the "almost full" notice: these codes have other causes, so only a disk with nothing left counts.
const NO_SPACE_BYTES = 64 * 1024 * 1024
const NO_SPACE_SHARE = 0.05

/**
 * On a full disk SQLite can fail to create a file ("unable to open database file") or to grow the
 * `-shm` file ("disk I/O error") instead of reporting SQLITE_FULL. Call it in the worker, whose
 * SQLite just used the same volumes: a batch error loses its SQLite code on the way to the host.
 */
export function journalSqlStorageFailure(
  error: unknown,
  stateDirectory: string
): JournalSqlFailure {
  const failure = journalSqlFailure(error)
  if (isSqliteCorruptionCode(failure)) {
    try {
      writeFileSync(journalDamageMarkPath(stateDirectory), '', { flag: 'a' })
    } catch {
      // Without the mark the chats stay as unreadable as they are.
    }
  }
  // Whether an indeterminate write landed is unknown, so it must not read as one to repeat.
  const indeterminate = error instanceof JournalSqlBatchError && error.outcome === 'indeterminate'
  if (!indeterminate && storageCapacityErrorCode(error) === null) {
    const errcode = sqliteErrcode(error)
    if (
      (errcode === SQLITE_CANTOPEN &&
        (volumeIsFull(stateDirectory) || volumeIsFull(sqliteTempDirectory()))) ||
      (errcode === SQLITE_IOERR_SHMSIZE && volumeIsFull(stateDirectory))
    ) {
      failure.code = 'ENOSPC'
    }
  }
  return failure
}

function sqliteErrcode(error: unknown): unknown {
  const cause = error instanceof JournalSqlBatchError ? error.cause : error
  return cause instanceof Error && 'errcode' in cause ? cause.errcode : undefined
}

// SQLite passes over a missing folder, and tries /var/tmp before Node's /tmp default: often another volume on Linux.
function sqliteTempDirectory(): string {
  return process.platform === 'win32'
    ? tmpdir()
    : ([process.env.SQLITE_TMPDIR, process.env.TMPDIR].find((path) => path && existsSync(path)) ??
        '/var/tmp')
}

function volumeIsFull(directory: string): boolean {
  try {
    const { bavail, bsize, blocks } = statfsSync(directory)
    return bavail * bsize < Math.min(NO_SPACE_BYTES, blocks * bsize * NO_SPACE_SHARE)
  } catch {
    return false
  }
}
