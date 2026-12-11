export type ProfileStateDatabaseOpenErrorCode =
  | 'unreadable'
  | 'identity-mismatch'
  | 'invalid-profile-id'
  | 'newer-schema'
  | 'wal-shm-unsupported'

const SQLITE_WAL_SHM_ERRCODES = new Set([
  15, // SQLITE_PROTOCOL
  4618, // SQLITE_IOERR_SHMOPEN
  4874, // SQLITE_IOERR_SHMSIZE
  5130, // SQLITE_IOERR_SHMLOCK
  5386 // SQLITE_IOERR_SHMMAP
])

const SQLITE_WAL_SHM_CODES = new Set([
  'SQLITE_PROTOCOL',
  'SQLITE_IOERR_SHMOPEN',
  'SQLITE_IOERR_SHMSIZE',
  'SQLITE_IOERR_SHMLOCK',
  'SQLITE_IOERR_SHMMAP'
])

export class ProfileStateDatabaseOpenError extends Error {
  readonly code: ProfileStateDatabaseOpenErrorCode
  readonly cause: unknown

  constructor(code: ProfileStateDatabaseOpenErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'ProfileStateDatabaseOpenError'
    this.code = code
    this.cause = cause
  }
}

export function isSqliteWalShmUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const errcode =
    'errcode' in error && typeof error.errcode === 'number' ? error.errcode : undefined
  if (errcode !== undefined && SQLITE_WAL_SHM_ERRCODES.has(errcode)) {
    return true
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  return code !== undefined && SQLITE_WAL_SHM_CODES.has(code)
}

export function isNonCorruptProfileStateOpenError(error: unknown): boolean {
  return (
    error instanceof ProfileStateDatabaseOpenError &&
    (error.code === 'newer-schema' || error.code === 'wal-shm-unsupported')
  )
}

export function profileStateWalShmFailureText(directory: string): string {
  return [
    `Orca cannot open profile state in ${directory} because this filesystem does not support SQLite WAL shared memory (mmap).`,
    'Your profile database is not corrupt; this typically happens when your home or data directory is on a network or FUSE filesystem (such as NFS, MooseFS, SMB, or SSHFS).',
    'Point Orca at a writable local filesystem instead by setting ORCA_USER_DATA=<local-dir> (or moving your Orca data directory to local disk).'
  ].join('\n')
}
