import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import {
  getReviewExcerptLines,
  MAX_EXCERPT_LINES
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'

// Notes are stored and synced whole, so a line of a minified file must not travel with one.
const MAX_EXCERPT_LINE_LENGTH = 500

/** The noted code to keep with a diff note, or undefined when those lines are blank. */
export function getDiffCommentExcerpt(
  modelLines: readonly string[],
  note: Pick<DiffComment, 'lineNumber' | 'startLine'>
): string | undefined {
  const firstLine = note.startLine ?? note.lineNumber
  const noted = modelLines.slice(firstLine - 1, note.lineNumber)
  const excerpt = getReviewExcerptLines(noted.join('\n'), {
    startLine: 1,
    lineNumber: noted.length
  })
    .map((line) => ellipsizeCodeUnits(line, MAX_EXCERPT_LINE_LENGTH))
    .join('\n')
  return noted.some((line) => line.trim()) ? excerpt : undefined
}

/** The line to show a saved note under: its own, unless its code is now in exactly one other place. */
export function findDiffCommentLine(
  modelLines: readonly string[],
  { source, selectedText, startLine, lineNumber }: DiffComment
): number {
  if (source !== 'diff' || !selectedText) {
    return lineNumber
  }
  const height = lineNumber - (startLine ?? lineNumber) + 1
  // A longer range is saved without its middle, so it can't be found again.
  if (height > MAX_EXCERPT_LINES) {
    return lineNumber
  }
  const firstLine = selectedText.split('\n', 1)[0].trimEnd()
  const isAt = (end: number): boolean =>
    modelLines[end - height]?.trimEnd() === firstLine &&
    modelLines
      .slice(end - height, end)
      .join('\n')
      .trimEnd() === selectedText
  if (isAt(lineNumber)) {
    return lineNumber
  }
  let found: number | undefined
  for (let end = height; end <= modelLines.length; end++) {
    if (isAt(end)) {
      if (found !== undefined) {
        return lineNumber
      }
      found = end
    }
  }
  return found ?? lineNumber
}
