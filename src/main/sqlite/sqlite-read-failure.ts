import { errorMessage } from '../../shared/errors/error-message'

// #15036: retry transient contention, but missing wal-index is structural; opaque driver text must not conflate them.

/** Primary result codes; extended codes pack the primary code in the low byte. */
const SQLITE_BUSY = 5
const SQLITE_LOCKED = 6
const SQLITE_CORRUPT = 11
const SQLITE_CANTOPEN = 14
const SQLITE_NOTADB = 26

// Relayed app-server errors omit errcode, so Codex index-heal also needs message matching.
const CONTENTION_MESSAGE = /SQLITE_(?:BUSY|LOCKED)|database (?:is )?(?:busy|locked)/i

export function sqliteErrcode(error: unknown): number | null {
  if (!error || typeof error !== 'object') {
    return null
  }
  const errcode = 'errcode' in error ? error.errcode : undefined
  if (typeof errcode === 'number' && Number.isFinite(errcode)) {
    return errcode
  }
  const isBunSqlite =
    ('name' in error && error.name === 'SQLiteError') ||
    ('code' in error && typeof error.code === 'string' && error.code.startsWith('SQLITE_'))
  const errno = isBunSqlite && 'errno' in error ? error.errno : undefined
  return typeof errno === 'number' && Number.isFinite(errno) ? errno : null
}

function primaryErrcode(error: unknown): number | null {
  const errcode = sqliteErrcode(error)
  return errcode === null ? null : errcode & 0xff
}

export function isSqliteDriverError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ERR_SQLITE_ERROR'
}

/** By code alone: an error passed between threads or wrapped by its caller loses the driver's own type. */
export function isSqliteCorruptionCode(error: unknown): boolean {
  const errcode = primaryErrcode(error)
  return errcode === SQLITE_CORRUPT || errcode === SQLITE_NOTADB
}

export function isSqliteCorruption(error: unknown): boolean {
  return isSqliteDriverError(error) && isSqliteCorruptionCode(error)
}

/** Transient contention may succeed on retry; never persist it as permanent failure. */
export function isTransientSqliteContention(error: unknown): boolean {
  const errcode = primaryErrcode(error)
  if (errcode === SQLITE_BUSY || errcode === SQLITE_LOCKED) {
    return true
  }
  return CONTENTION_MESSAGE.test(errorMessage(error))
}

const SQLITE_NOMEM = 7
const SQLITE_READONLY = 8
const SQLITE_IOERR = 10
const SQLITE_FULL = 13
const STORAGE_ERRCODES = new Set([
  SQLITE_BUSY,
  SQLITE_LOCKED,
  SQLITE_NOMEM,
  SQLITE_READONLY,
  SQLITE_IOERR,
  SQLITE_FULL,
  SQLITE_CANTOPEN
])

export function isSqliteReadOnly(error: unknown): boolean {
  return primaryErrcode(error) === SQLITE_READONLY
}

/**
 * The database or its disk failed, not the row being written: every other row would fail too.
 * Corruption is the caller's call: it may be one row's page or the whole file.
 */
export function isSqliteStorageFailure(error: unknown): boolean {
  const errcode = primaryErrcode(error)
  return (errcode !== null && STORAGE_ERRCODES.has(errcode)) || isTransientSqliteContention(error)
}

export type SqliteReadFailureKind =
  /** Another connection holds the lock; the same read can succeed later. */
  | 'contended'
  /** Required read-only WAL companion files unavailable, as on 9p/SMB/SSHFS without SQLite shared memory; retries cannot fix it. */
  | 'wal-index-unavailable'
  /** Anything else: corrupt file, wrong schema, permissions. */
  | 'unreadable'

/** Use caller-supplied presence evidence; an extra synchronous stat over WSL 9p could itself hang. */
export function classifySqliteReadFailure(args: {
  error: unknown
  databaseFileExists: boolean
}): SqliteReadFailureKind {
  if (isTransientSqliteContention(args.error)) {
    return 'contended'
  }
  // CANTOPEN with proven database presence means required companion files are unavailable.
  if (primaryErrcode(args.error) === SQLITE_CANTOPEN && args.databaseFileExists) {
    return 'wal-index-unavailable'
  }
  return 'unreadable'
}
