export type ReviewNoteLineRange = {
  startLine?: number
  lineNumber: number
}

/**
 * Remaps an open review note's 1-based line range after the document content changes.
 * Uses common prefix/suffix matching so edits strictly above or below the passage shift
 * or preserve its exact occurrence even when identical text appears multiple times.
 */
export function remapReviewNoteLineRange(
  previousContent: string,
  nextContent: string,
  range: ReviewNoteLineRange
): ReviewNoteLineRange {
  if (previousContent === nextContent) {
    return range
  }
  const prevLines = previousContent.replaceAll('\r\n', '\n').split('\n')
  const nextLines = nextContent.replaceAll('\r\n', '\n').split('\n')

  let prefix = 0
  const maxPrefix = Math.min(prevLines.length, nextLines.length)
  while (prefix < maxPrefix && prevLines[prefix] === nextLines[prefix]) {
    prefix++
  }

  let suffix = 0
  const maxSuffix = maxPrefix - prefix
  while (
    suffix < maxSuffix &&
    prevLines[prevLines.length - 1 - suffix] === nextLines[nextLines.length - 1 - suffix]
  ) {
    suffix++
  }

  const start = range.startLine ?? range.lineNumber
  const end = range.lineNumber

  // Edit was strictly below the note's range: untouched.
  if (end <= prefix) {
    return range
  }

  // Edit was strictly above the note's range: shift by line count delta.
  const delta = nextLines.length - prevLines.length
  if (start - 1 >= prevLines.length - suffix) {
    const nextLineNumber = Math.max(1, end + delta)
    if (range.startLine === undefined) {
      return { lineNumber: nextLineNumber }
    }
    const nextStartLine = Math.max(1, start + delta)
    return {
      startLine: nextStartLine === nextLineNumber ? undefined : nextStartLine,
      lineNumber: nextLineNumber
    }
  }

  return range
}
