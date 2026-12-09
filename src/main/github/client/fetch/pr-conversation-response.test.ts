import { describe, expect, it } from 'vitest'
import { getPRInlineCommentPlacement } from '../../../../shared/github/comments/pr-inline-comment-placement'
import { mapPRConversationSources, type PRReviewThread } from './pr-conversation-response'

function reviewThread(overrides: Partial<PRReviewThread>): PRReviewThread {
  return {
    id: 'thread-1',
    isResolved: false,
    line: 12,
    startLine: null,
    originalLine: 12,
    originalStartLine: null,
    diffSide: 'RIGHT',
    rootHunk: { nodes: [{ diffHunk: '@@ -10,4 +10,3 @@\n a\n-old12\n-old13\n c' }] },
    comments: {
      nodes: [
        {
          id: 'node-1',
          databaseId: 1,
          author: { login: 'reviewer', avatarUrl: '' },
          body: 'why was this removed?',
          createdAt: '2026-12-01T10:00:00Z',
          url: 'https://github.com/o/r/pull/1#discussion_r1',
          path: 'src/a.ts'
        }
      ]
    },
    ...overrides
  }
}

describe('review thread inline placement', () => {
  it.each([
    ['a RIGHT thread', { diffSide: 'RIGHT' }, { path: 'src/a.ts', line: 12, startLine: undefined }],
    [
      'a multi-line thread without a side',
      { diffSide: null, startLine: 10 },
      { path: 'src/a.ts', line: 12, startLine: 10 }
    ],
    ['a LEFT thread on a removed line', { diffSide: 'LEFT' }, null],
    ['a multi-line LEFT thread', { diffSide: 'LEFT', startLine: 10 }, null],
    ['an outdated RIGHT thread', { diffSide: 'RIGHT', line: null }, null]
  ] satisfies [string, Partial<PRReviewThread>, unknown][])(
    'places %s',
    async (_name, overrides, expected) => {
      const { reviewComments } = await mapPRConversationSources({
        reviewThreads: { nodes: [reviewThread(overrides)] }
      })

      expect(reviewComments).toHaveLength(1)
      // The conversation list keeps the reviewer's line even when the diff cannot place it.
      expect(reviewComments[0].line).toBe(12)
      expect(getPRInlineCommentPlacement(reviewComments[0])).toEqual(expected)
    }
  )
})
