import { describe, expect, it } from 'vitest'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import type { PRCommentGroup } from '../../../../../../shared/source-control/review-comments/pr-comment-groups'
import {
  acknowledgePRCommentsAfterAiLaunch,
  attachPRReviewReplyParent
} from './pr-comments-ai-launch-ack'

function comment(overrides: Partial<PRComment>): PRComment {
  return {
    id: 1,
    author: 'reviewer',
    authorAvatarUrl: '',
    body: 'b',
    createdAt: '',
    url: '',
    ...overrides
  }
}

function thread(threadId: string, isResolved: boolean): PRCommentGroup {
  return {
    kind: 'thread',
    threadId,
    root: comment({ threadId, isResolved }),
    replies: []
  }
}

describe('acknowledgePRCommentsAfterAiLaunch', () => {
  // Why: sending comments to an agent must never post on the host; it only resolves open threads.
  it('resolves only open threads and skips everything else', async () => {
    const resolved: string[] = []
    const counts = await acknowledgePRCommentsAfterAiLaunch({
      groups: [
        thread('open-ok', false),
        thread('open-fails', false),
        thread('already-resolved', true),
        {
          kind: 'standalone',
          comment: comment({
            url: 'https://github.com/o/r/pull/1#pullrequestreview-9'
          })
        },
        {
          kind: 'standalone',
          comment: comment({
            url: 'https://github.com/o/r/pull/1#issuecomment-7'
          })
        }
      ],
      resolveThread: async (threadId) => {
        resolved.push(threadId)
        return threadId !== 'open-fails'
      }
    })

    expect(resolved.sort()).toEqual(['open-fails', 'open-ok'])
    expect(counts).toEqual({ resolved: 1, skipped: 3, failed: 1 })
  })
})

describe('attachPRReviewReplyParent', () => {
  it('gives a posted reply the parent line and the side that line counts', () => {
    const parent = comment({
      id: 1,
      threadId: 'T',
      path: 'a.ts',
      line: 10,
      diffSide: 'LEFT'
    })
    const reply = comment({ id: 2 })

    expect(attachPRReviewReplyParent(reply, parent)).toMatchObject({
      threadId: 'T',
      path: 'a.ts',
      line: 10,
      diffSide: 'LEFT'
    })
    expect(
      attachPRReviewReplyParent({ ...reply, line: 11, diffSide: 'RIGHT' }, parent)
    ).toMatchObject({
      line: 11,
      diffSide: 'RIGHT'
    })
  })
})
