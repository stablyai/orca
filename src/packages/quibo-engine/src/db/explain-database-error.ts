import { EngineError } from '../contracts/errors'

export type DatabaseName = 'local' | 'central'

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
  'EPIPE'
])

const UNREACHABLE = {
  local:
    'The local database is unreachable. Check that PostgreSQL is running and that QUIBO_ENGINE_DSN points to it.',
  central:
    'The central database is unreachable. Check your network connection and that the database server is running.'
}

const REFUSED = {
  local: 'The local database refused the login. Check the user and password in QUIBO_ENGINE_DSN.',
  central:
    'The central database refused this login; it may have been revoked. Ask your administrator for a new one and update QUIBO_ENGINE_CENTRAL_DSN.'
}

const MISSING = {
  local: 'The local database does not exist. Create it or correct QUIBO_ENGINE_DSN.',
  central: 'The central database does not exist. Correct QUIBO_ENGINE_CENTRAL_DSN.'
}

function messageFor(error: Error, database: DatabaseName): string | null {
  const code = 'code' in error ? String(error.code) : ''
  if (code === '28000' || code === '28P01') {
    return REFUSED[database]
  }
  if (code === '3D000') {
    return MISSING[database]
  }
  const lost =
    NETWORK_CODES.has(code) ||
    // A missing Unix socket; other ENOENTs are not about the server.
    (code === 'ENOENT' && 'syscall' in error && error.syscall === 'connect') ||
    code.startsWith('08') ||
    code.startsWith('57P') ||
    /timeout exceeded when trying to connect|^Connection terminated/.test(error.message)
  return lost ? UNREACHABLE[database] : null
}

/** Turns a driver error about reaching or signing in to a database into one a person can act on. */
export function explainDatabaseError(error: unknown, database: DatabaseName): unknown {
  if (!(error instanceof Error) || error instanceof EngineError) {
    return error
  }
  const message = messageFor(error, database)
  return message ? Object.assign(new EngineError('offline', message), { cause: error }) : error
}
