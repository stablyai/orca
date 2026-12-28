export class JournalConversionStorageError extends Error {
  /** `skipped` for one chat whose estimate (`needed` bytes) doesn't fit: the pass goes on. */
  constructor(
    readonly skipped = false,
    readonly needed = 0
  ) {
    super('journal conversion deferred for storage')
    this.name = 'JournalConversionStorageError'
  }
}

export function isJournalConversionStorageError(
  error: unknown
): error is JournalConversionStorageError {
  return error instanceof JournalConversionStorageError
}
