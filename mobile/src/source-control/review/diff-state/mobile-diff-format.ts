import type { MobileDiffLine } from './mobile-diff-lines'

/** A diff's line rows carry this id, so the page itself finds the row under a finger or at the list's top. */
export const DIFF_LINE_ID_PREFIX = 'orca-review-diff-line-'

export function mobileDiffLinePrefix(kind: MobileDiffLine['kind']): string {
  if (kind === 'add') {
    return '+'
  }
  if (kind === 'delete') {
    return '-'
  }
  return ' '
}

export function mobileDiffLineNumber(line: MobileDiffLine): string {
  return String(line.newLineNumber ?? line.oldLineNumber ?? '')
}
