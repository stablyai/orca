export type ProfileStateDatabaseOpenErrorCode =
  | 'unreadable'
  | 'identity-mismatch'
  | 'invalid-profile-id'
  | 'newer-schema'
  | 'wal-shared-memory-unavailable'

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

export function profileStateDatabaseOpenFailure(
  message: string,
  cause: unknown
): ProfileStateDatabaseOpenError {
  if (
    cause instanceof Error &&
    'code' in cause &&
    cause.code === 'ERR_SQLITE_ERROR' &&
    'errcode' in cause &&
    cause.errcode === 5386
  ) {
    return new ProfileStateDatabaseOpenError(
      'wal-shared-memory-unavailable',
      [
        message,
        'SQLite could not map the profile WAL shared-memory file (SQLITE_IOERR_SHMMAP, 5386). This mapping error does not establish database corruption.',
        'Network filesystems may not support this mapping. Close every Orca and orcad using this data directory, then copy the complete Orca data directory, including database sidecars, to a writable local filesystem. Keep the original files.',
        'Set ORCA_USER_DATA_PATH to the copied data root for Orca or `orca serve`; set ORCA_USER_DATA for standalone `orcad`.',
        'If a service pins the old data root, stop and uninstall that service before copying, then install it again after setting the new root.'
      ].join('\n'),
      cause
    )
  }
  return new ProfileStateDatabaseOpenError('unreadable', message, cause)
}
