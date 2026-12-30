/** A provider cursor is optional; omit the empty start/reply cursor instead of failing handle validation. */
export function museResumeCursorHandle(viewCursor: string): { resumeCursor?: string } {
  return viewCursor.length > 0 ? { resumeCursor: viewCursor } : {}
}
