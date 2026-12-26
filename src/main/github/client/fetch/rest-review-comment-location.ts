import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { PRComment } from '../../../../shared/github/comments/comment-types'

const locationSchema = lazyZodSchema(() =>
  z.object({
    path: z.string(),
    subject_type: z.string().nullish(),
    side: z.string().nullish(),
    line: z.number().nullish(),
    original_line: z.number().nullish(),
    start_line: z.number().nullish(),
    original_start_line: z.number().nullish()
  })
)

/** Where a REST review comment sits, or nothing for the other conversation rows, which have no path. */
export function restReviewCommentLocation(
  row: unknown
): Pick<PRComment, 'path' | 'side' | 'line' | 'startLine' | 'isOutdated'> {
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
    startLine: location.start_line ?? location.original_start_line ?? undefined,
    isOutdated: location.line === null
  }
}
