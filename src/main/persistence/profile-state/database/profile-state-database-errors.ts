import { isSqliteReadOnly } from '../../../sqlite/sqlite-read-failure'

export type ProfileStateDatabaseOpenErrorCode =
  | 'unreadable'
  | 'identity-mismatch'
  | 'invalid-profile-id'
  | 'newer-schema'
  | 'wal-shm-unsupported'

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

export function isNonCorruptProfileStateOpenError(error: unknown): boolean {
  return (
    error instanceof ProfileStateDatabaseOpenError &&
    (error.code === 'newer-schema' ||
      error.code === 'wal-shm-unsupported' ||
      isSqliteReadOnly(error.cause))
  )
}
