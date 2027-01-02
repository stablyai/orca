import { describe, expect, it } from 'vitest'
import type { PRComment } from '#shared/github/comments/comment-types'
import { buildInlineReviewComments } from './github-review-diff-comments'

function makeInlinePRComment(overrides: Partial<PRComment> = {}): PRComment {
  return {
    id: 1,
    author: 'reviewer',
    body: 'Please rename this variable.',
    createdAt: '2026-07-01T12:00:00.000Z',
    url: 'https://github.com/stablyai/orca/pull/1#discussion_r1',
    path: 'src/index.ts',
    line: 42,
    side: 'RIGHT',
    ...overrides
  } as PRComment
}

describe('buildInlineReviewComments', () => {
  it('maps isResolved onto decorated inline diff comments', () => {
    const resolved = makeInlinePRComment({ id: 1, isResolved: true })
    const unresolved = makeInlinePRComment({ id: 2, isResolved: false })
    const unknown = makeInlinePRComment({ id: 3, isResolved: undefined })

    const result = buildInlineReviewComments([resolved, unresolved, unknown], 'repo-1', 42)

    expect(result).toHaveLength(3)
    expect(result[0]?.isResolved).toBe(true)
    expect(result[1]?.isResolved).toBe(false)
    expect(result[2]?.isResolved).toBeUndefined()
  })
})
