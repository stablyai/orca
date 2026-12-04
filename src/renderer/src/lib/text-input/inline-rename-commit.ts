export type InlineRenameCommit = { kind: 'cancel' } | { kind: 'save'; text: string | null }

/** Trim the draft, cancel when unchanged, and treat blank per `clearBlank`. */
export function getInlineRenameCommit(
  current: string,
  next: string
): { kind: 'cancel' } | { kind: 'save'; text: string }
export function getInlineRenameCommit(
  current: string,
  next: string,
  options: { clearBlank: true }
): InlineRenameCommit
export function getInlineRenameCommit(
  current: string,
  next: string,
  options: { clearBlank?: boolean } = {}
): InlineRenameCommit {
  const trimmed = next.trim()
  if (trimmed === current.trim()) {
    return { kind: 'cancel' }
  }
  if (!trimmed) {
    return options.clearBlank ? { kind: 'save', text: null } : { kind: 'cancel' }
  }
  return { kind: 'save', text: trimmed }
}
