import { describe, expect, it } from 'vitest'
import { threadDiffLines } from '../../../../shared/github/comments/pr-comment-diff-hunk'
import {
  groupPRComments,
  isResolvedPRCommentGroup
} from '../../../../shared/source-control/review-comments/pr-comment-groups'
import { getPRInlineCommentPlacement } from '../../../../shared/github/comments/pr-inline-comment-placement'
import { mapReviewCommentResponse } from '../map/review-comment-response'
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

it('keeps old-file line numbers separate from new-file previews for a comment on a deletion', async () => {
  const thread = reviewThread({
    diffSide: 'LEFT',
    startDiffSide: 'LEFT',
    startLine: 10,
    originalStartLine: 10,
    rootHunk: { nodes: [{ diffHunk: '@@ -10,4 +10,3 @@\n-old\n+new\n same\n-removed' }] }
  })
  const {
    reviewComments: [root]
  } = await mapPRConversationSources({ reviewThreads: { nodes: [thread] } })
  expect(root.diffHunk).toBeUndefined()
  expect(root.originalDiffHunk).toBe('-old\n+new\n same\n-removed')
  expect(
    threadDiffLines(root.originalDiffHunk ?? '', 12, root.startLine, root.side).map(
      (row) => row.number
    )
  ).toEqual([10, null, 11, 12])
})

it.each([
  [12, '-removed'],
  [11, undefined]
] satisfies [number, string | undefined][])(
  'accepts only a repeated start for a one-line deletion without an original range (start %i)',
  async (startLine, expected) => {
    const thread = reviewThread({
      diffSide: 'LEFT',
      startDiffSide: null,
      startLine,
      rootHunk: { nodes: [{ diffHunk: '@@ -12 +11,0 @@\n-removed' }] }
    })
    const {
      reviewComments: [root]
    } = await mapPRConversationSources({ reviewThreads: { nodes: [thread] } })
    expect(root.originalDiffHunk).toBe(expected)
  }
)

// GitHub answers line 1 for a comment on the whole file, in GraphQL and in REST.
it('gives a comment on the whole file, and a reply to it, no line', async () => {
  const thread = reviewThread({
    subjectType: 'FILE',
    isOutdated: true,
    line: 1,
    originalLine: 1,
    rootHunk: { nodes: [{ diffHunk: '' }] }
  })
  const {
    reviewComments: [root]
  } = await mapPRConversationSources({ reviewThreads: { nodes: [thread] } })
  expect(root).toMatchObject({ path: 'src/a.ts', threadId: 'thread-1', isOutdated: true })
  expect(root.line).toBeUndefined()
  expect(getPRInlineCommentPlacement({ ...root, isOutdated: false })).toBeNull()

  const reply = await mapReviewCommentResponse(
    { id: 2, user: null, path: 'src/a.ts', line: 1, subject_type: 'file' },
    'done',
    root.path,
    root.line
  )
  expect(reply.line).toBeUndefined()
})

it('keeps why GitHub hides a review and counts it as resolved', async () => {
  const review = (databaseId: number, isMinimized: boolean) => ({
    id: `review-${databaseId}`,
    databaseId,
    isMinimized,
    minimizedReason: isMinimized ? 'outdated' : null,
    author: { __typename: 'Bot', login: 'review-bot', avatarUrl: '' },
    body: 'Found 2 potential issues.',
    createdAt: '2026-12-01T10:00:00Z',
    url: `https://github.com/o/r/pull/1#pullrequestreview-${databaseId}`
  })
  const { reviewSummaries = [] } = await mapPRConversationSources({
    reviews: { nodes: [review(1, true), review(2, false)] }
  })

  expect(reviewSummaries.map((comment) => comment.hiddenReason)).toEqual(['outdated', undefined])
  expect(groupPRComments(reviewSummaries).map(isResolvedPRCommentGroup)).toEqual([true, false])
})
