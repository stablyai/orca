import { isTransientSqliteContention } from '../../sqlite/sqlite-read-failure'

/** The acknowledgement was lost, or the worker identified a temporary storage failure. */
export class RetryableVibeLedgerError extends Error {}

export class VibeLedgerAccessError extends RetryableVibeLedgerError {}

export function isRetryableVibeLedgerError(error: unknown): boolean {
  if (error instanceof RetryableVibeLedgerError) {
    return true
  }
  if (!(error instanceof Error)) {
    return false
  }
  if ('code' in error && typeof error.code === 'string' && error.code !== 'ERR_SQLITE_ERROR') {
    return [
      'EAGAIN',
      'EBUSY',
      'EINTR',
      'EIO',
      'EACCES',
      'EPERM',
      'EROFS',
      'ETIMEDOUT',
      'EMFILE',
      'ENFILE',
      'ENOSPC',
      'SQLITE_BUSY',
      'SQLITE_LOCKED',
      'SQLITE_FULL',
      'SQLITE_IOERR'
    ].includes(error.code)
  }
  return (
    isTransientSqliteContention(error) ||
    ('errcode' in error &&
      typeof error.errcode === 'number' &&
      [3, 8, 10, 13, 14].includes(error.errcode & 0xff))
  )
}
