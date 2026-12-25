import { describe, expect, it } from 'vitest'
import {
  referenceAttachment,
  referenceRepo,
  referenceReview,
  referenceWorkspace
} from './workspace-reference-fixtures.test-support'
import {
  getCardReviewReferenceRequest,
  pickCurrentCardReview
} from './worktree-card-current-review'

const open = referenceReview(7)
const merged = referenceReview(7, { state: 'merged' })
const failing = referenceReview(7, { status: 'failure' })
const workspace = { ...referenceWorkspace, linkedItems: [referenceAttachment(7)] }
const request = getCardReviewReferenceRequest(workspace, referenceRepo, open)

describe('pickCurrentCardReview', () => {
  it('never lets an open read replace a merged one, whichever came last', () => {
    expect(request).not.toBeNull()
    expect(pickCurrentCardReview(merged, 1, request, { data: open, fetchedAt: 2 })).toBe(merged)
    expect(pickCurrentCardReview(open, 2, request, { data: merged, fetchedAt: 1 })).toBe(merged)
  })

  it('otherwise shows the newer read', () => {
    expect(pickCurrentCardReview(open, 2, request, { data: failing, fetchedAt: 1 })).toBe(open)
    expect(pickCurrentCardReview(open, 1, request, { data: failing, fetchedAt: 2 })).toBe(failing)
  })

  it('ignores a cached read of another PR', () => {
    const other = { data: referenceReview(8, { state: 'merged' }), fetchedAt: 2 }
    expect(pickCurrentCardReview(open, 1, request, other)).toBe(open)
  })
})
