export type FileWriteStep = 'folder' | 'temp' | 'backup' | 'replace'

// Out-of-band tag so error message, code, path and class stay unchanged for callers.
const fileWriteSteps = new WeakMap<object, FileWriteStep>()

export function tagFileWriteStep<T>(error: T, step: FileWriteStep): T {
  if (typeof error === 'object' && error !== null && !fileWriteSteps.has(error)) {
    fileWriteSteps.set(error, step)
  }
  return error
}

export function fileWriteStep(error: unknown): FileWriteStep | undefined {
  return typeof error === 'object' && error !== null ? fileWriteSteps.get(error) : undefined
}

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
