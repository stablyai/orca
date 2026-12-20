import { describe, expect, it } from 'vitest'
import { markMobileDiffCommentsSent } from './mobile-diff-comment-edit'
import { normalizeMobileDiffComments } from './mobile-diff-comments'

const tag = { runId: 'r', reviewerId: 'x', reviewerLabel: 'X', severity: 'nit', title: 't' }
const stored = {
  id: 'n',
  worktreeId: 'w',
  filePath: 'a.ts',
  lineNumber: 3,
  body: 'finding',
  createdAt: 1,
  side: 'modified',
  aiReview: tag
}

describe('phone review notes', () => {
  it('keep the review tag and mark only the revision that was sent', () => {
    const [sent] = normalizeMobileDiffComments([stored], 'w')
    expect(sent.aiReview).toEqual(tag)
    const also = [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'b' }]
    const [joined] = normalizeMobileDiffComments([{ ...stored, aiReview: { ...tag, also } }], 'w')
    expect(markMobileDiffCommentsSent([joined], [sent], 5)[0].sentAt).toBeUndefined()
    expect(markMobileDiffCommentsSent([sent], [sent], 5)[0].sentAt).toBe(5)
  })
})
