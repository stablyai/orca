import { isPostgresPoolConnectFailure } from './postgres-pool-pressure.js'
import {
  isPostgresReadTimeout,
  isRelayDatabaseLayerError
} from './relay-database-rejection-fence.js'

export function retryablePostgresTransactionError(error: unknown): boolean {
  const code = String((error as { code?: unknown }).code)
  // 57014 aborts like lock timeout; use bounded transaction retry instead of terminal failure.
  return code === '40P01' || code === '40001' || code === '55P03' || code === '57014'
}

export function isRelayDatabaseTransientError(error: unknown): boolean {
  // Runs inside the query catch, where a thrown null or undefined would turn a
  // database failure into a TypeError that buries it.
  const code = String((error as { code?: unknown } | null)?.code)
  if (
    [
      '40P01',
      '40001',
      '55P03',
      '57014',
      '53300',
      '57P03',
      '08000',
      '08001',
      '08003',
      '08006',
      // The server ended the session: pg_terminate_backend or a fast/immediate shutdown.
      '57P01',
      '57P02',
      // The server ended a session idle in a transaction past its limit (a database stall).
      '25P03'
    ].includes(code)
  ) {
    return true
  }
  // The connection dropped mid-statement: pg's own message, or the socket's reset. Only from
  // the database layer, since any other socket can raise the same errno.
  if (
    isRelayDatabaseLayerError(error) &&
    (code === 'ECONNRESET' ||
      code === 'EPIPE' ||
      String((error as { message?: unknown }).message).startsWith('Connection terminated'))
  ) {
    return true
  }
  // Lost reply answers 503 but may have committed: no transaction retry. Startup reconcile alone retries convergent upserts (cell-admission-startup.ts).
  if (isPostgresReadTimeout(error)) {
    return true
  }
  // A pool that cannot hand out a client reports no SQLSTATE at all, so the
  // acquire boundary owns that vocabulary.
  return isPostgresPoolConnectFailure(error)
}

// pg may still call ended sessions queryable until socket end; destroy on release or the next caller inherits a dead connection.
const SESSION_ENDING_CODES = new Set(['57P01', '57P02', '57P03', '57P04', '57P05', '25P03'])
export function endsPostgresSession(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const code = 'code' in error ? String(error.code) : ''
  if (SESSION_ENDING_CODES.has(code) || code.startsWith('08')) {
    return true
  }
  return error instanceof Error && error.message.startsWith('Connection terminated')
}
