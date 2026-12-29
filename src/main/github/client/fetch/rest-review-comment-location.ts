import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { PRComment } from '#shared/github/comments/comment-types'
import { reviewRangeStart } from './review-range-start'

const locationSchema = lazyZodSchema(() =>
  z.object({
    path: z.string(),
    subject_type: z.string().nullish(),
    side: z.string().nullish(),
    line: z.number().nullish(),
    original_line: z.number().nullish(),
    start_line: z.number().nullish(),
    original_start_line: z.number().nullish(),
    start_side: z.string().nullish(),
    diff_hunk: z.string().nullish()
  })
)

/** Where a REST review comment sits, or nothing for the other conversation rows, which have no path. */
export function restReviewCommentLocation(
  row: unknown
): Pick<
  PRComment,
  'path' | 'side' | 'line' | 'startLine' | 'removedLinesBeforeStart' | 'isOutdated'
> {
  const location = locationSchema.safeParse(row).data
  if (!location) {
    return {}
  }
  const side = location.side === 'LEFT' ? 'LEFT' : 'RIGHT'
  // GitHub reports line 1 for a comment on the whole file.
  if (location.subject_type === 'file') {
    return { path: location.path, side }
  }
  return {
    path: location.path,
    side,
    line: location.line ?? location.original_line ?? undefined,
    ...reviewRangeStart({
      side: location.side,
      startSide: location.start_side,
      line: location.line,
      startLine: location.start_line,
      originalLine: location.original_line,
      originalStartLine: location.original_start_line,
      diffHunk: location.diff_hunk
    }),
    isOutdated: location.line === null
  }
}
