import { describe, expect, it } from 'vitest'
import { markMobileDiffCommentsSent } from './mobile-diff-comment-edit'
import {
  normalizeMobileDiffComments,
  removeDeliveredMobileDiffComments
} from './mobile-diff-comments'
import { applyDiffCommentWrite } from '../../../../../src/shared/file-review/diff-comment-mutation'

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

  it('leave the hand-over to the host, so a rerun there since keeps its newer finding', () => {
    const [sent] = normalizeMobileDiffComments([stored], 'w')
    const also = (body: string) => [
      { reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit' as const, title: 'u', body }
    ]
    const [joined, rerun] = normalizeMobileDiffComments(
      [
        { ...stored, aiReview: { ...tag, also: also('first') } },
        { ...stored, aiReview: { ...tag, also: also('rerun') } }
      ],
      'w'
    )
    const write = {
      diffComments: removeDeliveredMobileDiffComments([joined], [sent]),
      diffCommentsBase: [joined]
    }
    const [left, ...rest] = applyDiffCommentWrite([rerun], {
      ...write,
      deliveredDiffCommentSnapshots: [sent]
    })!
    expect([rest, left.body, left.aiReview?.reviewerId]).toEqual([[], 'rerun', 'y'])
    // A host without the delivered cleanup keeps the joined note whole to send again.
    expect(applyDiffCommentWrite([rerun], write)).toEqual([rerun])
  })
})
