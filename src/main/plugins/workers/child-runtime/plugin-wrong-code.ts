/** Whether an import failed because the code itself is wrong, as far as that is certain. Anything
 *  else, such as a file that cannot be read now, may pass by itself. */
export function isWrongCode(error: unknown): boolean {
  if (error instanceof AggregateError) {
    return error.errors.some(isWrongCode)
  }
  if (!(error instanceof Error)) {
    return false
  }
  if (error instanceof SyntaxError) {
    // Not the code but something it read while it loaded, such as a file saved only in part.
    return !/\bat <?(JSON\.)?parse\b/.test(error.stack ?? '')
  }
  // Bun names a place in the code, and none when it could not read the file.
  return error.name === 'BuildMessage'
    ? 'position' in error && Boolean(error.position)
    : isWrongCode(error.cause)
}
