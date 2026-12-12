import { isTransientSqliteContention } from '../sqlite/sqlite-read-failure'

/** The acknowledgement was lost, or the worker identified a temporary storage failure. */
export class RetryableVibeLedgerError extends Error {}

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
      [10, 13].includes(error.errcode & 0xff))
  )
}
