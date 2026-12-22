// Atomic writes can fail on a temporary file. Report the destination without changing retry or log details.
export function rethrowFileWriteError(error: unknown, path: string): never {
  if (error instanceof Error) {
    Object.assign(error, { path })
  }
  throw error
}
