export class VibeStoredSessionError extends Error {}

const sourceFileErrors = new Set([
  'EACCES',
  'EPERM',
  'ENOENT',
  'ENOTDIR',
  'ELOOP',
  'EISDIR',
  'ENXIO'
])

export function isVibeSourceFileError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && sourceFileErrors.has(String(error.code))
}
