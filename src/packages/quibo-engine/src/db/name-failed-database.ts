import { EngineError } from '../contracts/errors'

/** Driver errors do not say which of the two databases they came from. */
export function nameFailedDatabase(error: unknown, database: 'local' | 'central'): unknown {
  if (error instanceof Error && !(error instanceof EngineError)) {
    // A refused connection to several addresses has a code but no message.
    const detail = error.message || ('code' in error ? String(error.code) : error.name)
    error.message = `${database} database: ${detail}`
  }
  return error
}
