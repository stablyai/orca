import type { DiffComment } from '../../../../shared/file-review/diff-comment-types'
import { ellipsizeCodeUnits } from '../../../../shared/text/surrogate-safe-text-slice'
import { getReviewExcerptLines } from '@/lib/editor/markdown/review-notes/markdown-review-notes'

// Notes are stored and synced whole, so a line of a minified file must not travel with one.
const MAX_EXCERPT_LINE_LENGTH = 500

/** The noted code to keep with a diff note, or undefined when those lines are blank. */
export function getDiffCommentExcerpt(
  modelLines: readonly string[],
  note: Pick<DiffComment, 'lineNumber' | 'startLine'>
): string | undefined {
  const excerpt = getReviewExcerptLines(modelLines.join('\n'), note)
    .map((line) => ellipsizeCodeUnits(line, MAX_EXCERPT_LINE_LENGTH))
    .join('\n')
  return excerpt.trim() ? excerpt : undefined
}
