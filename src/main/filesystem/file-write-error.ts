// Atomic writes can fail on a temporary file. Report the destination without changing retry or log details.
export function rethrowFileWriteError(error: unknown, path: string): never {
  if (error instanceof Error) {
    Object.assign(error, { path })
  }
  throw error
}

// Atomic writers stage under a random v4 UUID; a user's own file may also end in .tmp.
const STAGED_FILE = /[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.tmp$/

/** The file an error names, or '' when it names none or only a staged copy. */
export function fileErrorPath(error: unknown): string {
  const path = typeof error === 'object' && error !== null && 'path' in error ? error.path : ''
  return typeof path === 'string' && !STAGED_FILE.test(path) ? path : ''
}
