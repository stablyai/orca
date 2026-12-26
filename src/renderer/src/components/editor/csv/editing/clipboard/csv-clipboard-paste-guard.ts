/** True when a paste event's type list already advertises an image or copied files. */
export function clipboardEventHoldsImageOrFiles(
  types: readonly string[],
  fileCount: number
): boolean {
  if (fileCount > 0) {
    return true
  }
  return types.some((type) => type === 'Files' || type.startsWith('image/'))
}

/**
 * Whether empty-or-present clipboard text should be applied to the CSV selection.
 * Image/file-only pastes often still advertise an empty `text/plain` flavor; applying
 * that would clear the selection. A true blank-cell copy is `text/plain` with no image
 * or file types, and must still clear (#57252).
 */
export function shouldApplyCsvClipboardText(input: {
  hasTextPlain: boolean
  text: string
  types: readonly string[]
  fileCount: number
}): boolean {
  if (!input.hasTextPlain) {
    return false
  }
  if (input.text === '' && clipboardEventHoldsImageOrFiles(input.types, input.fileCount)) {
    return false
  }
  return true
}
