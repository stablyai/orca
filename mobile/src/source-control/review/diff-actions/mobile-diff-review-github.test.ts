import { expect, it } from 'vitest'
import type { GitHubWorkItemDetails } from '../../../../../src/shared/github/work-items/work-item-types'
import { prCommentsSchema } from '../github-operations/github-pr-entity-reply-schema'
import { buildMobileDiffReviewGitHub } from './mobile-diff-review-github'

function hostComment(id: number, side: unknown) {
  return {
    id,
    author: 'reviewer',
    authorAvatarUrl: '',
    body: 'comment',
    createdAt: '2026-12-01T10:00:00Z',
    url: '',
    path: 'src/a.ts',
    threadId: `thread-${id}`,
    isResolved: false,
    isOutdated: false,
    line: 12,
    ...(side === undefined ? {} : { side })
  }
}

it('keeps threads on removed lines off the new-file line the host sends', () => {
  const comments = prCommentsSchema.parse([
    hostComment(1, 'RIGHT'),
    hostComment(2, 'LEFT'),
    hostComment(3, undefined),
    hostComment(4, 'SIDEWAYS')
  ])
  const github = buildMobileDiffReviewGitHub({
    prNumber: 1,
    prRepo: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the builder reads only comments, headSha, pullRequestId and files.
    details: { comments } as unknown as GitHubWorkItemDetails,
    localHeadOid: null
  })

  const threadIds = github.threadsByPath
    .get('src/a.ts')
    ?.get(12)
    ?.map((group) => group.threadId)
  expect(threadIds).toEqual(['thread-1', 'thread-3', 'thread-4'])
})
