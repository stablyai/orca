// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubReaction, PRComment } from '../../../../../shared/github/comments/comment-types'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { pendingPRCommentReactions } from '../requests/request-coordination'

const OTHER_USER: GitHubReaction = { content: '+1', count: 1, viewerHasReacted: false }
const WITH_VIEWER: GitHubReaction = { content: '+1', count: 2, viewerHasReacted: true }

function commentsWith(reaction: GitHubReaction): PRComment[] {
  return [
    {
      id: 1,
      body: 'looks good',
      author: 'alice',
      authorAvatarUrl: '',
      createdAt: '2026-12-22T00:00:00Z',
      url: 'https://github.com/org/repo/pull/7#issuecomment-1',
      reactionSubjectId: 'subject-1',
      reactions: [reaction]
    }
  ]
}

async function openPullRequest() {
  const prComments = vi.fn<() => Promise<PRComment[]>>()
  const setPRCommentReaction = vi.fn<() => Promise<boolean>>()
  vi.stubGlobal('api', { ...window.api, gh: { prComments, setPRCommentReaction } })
  const store = createTestStore()
  prComments.mockResolvedValueOnce(commentsWith(OTHER_USER))
  await store.getState().readPRComments('/repo', 7)
  return {
    prComments,
    setPRCommentReaction,
    read: (options: { force?: boolean; userRefresh?: boolean }) =>
      store.getState().readPRComments('/repo', 7, options),
    react: () => store.getState().setPRCommentReaction('/repo', 7, 'subject-1', '+1', true),
    cachedReactions: () => Object.values(store.getState().commentsCache)[0]?.data?.[0]?.reactions
  }
}

afterEach(() => {
  pendingPRCommentReactions.clear()
  vi.unstubAllGlobals()
})

it('keeps a saved reaction when a read started before the click lands late with old data', async () => {
  const pr = await openPullRequest()
  const lateRead = Promise.withResolvers<PRComment[]>()
  pr.prComments.mockReturnValueOnce(lateRead.promise)
  pr.setPRCommentReaction.mockResolvedValueOnce(true)

  const read = pr.read({ force: true })
  expect(await pr.react()).toBe(true)
  expect(pendingPRCommentReactions.size).toBe(0)
  lateRead.resolve(commentsWith(OTHER_USER))

  expect((await read)?.[0]?.reactions).toEqual([WITH_VIEWER])
  expect(pr.cachedReactions()).toEqual([WITH_VIEWER])
})

it('carries a saved reaction into the refresh that supersedes the read', async () => {
  const pr = await openPullRequest()
  const lateRead = Promise.withResolvers<PRComment[]>()
  pr.prComments.mockReturnValueOnce(lateRead.promise)
  pr.setPRCommentReaction.mockResolvedValueOnce(true)

  const read = pr.read({ force: true })
  await pr.react()
  // A failed refresh lands the reply of the read it replaced.
  pr.prComments.mockRejectedValueOnce(new Error('offline'))
  const refresh = pr.read({ userRefresh: true })
  lateRead.resolve(commentsWith(OTHER_USER))
  await Promise.all([read, refresh])

  expect(pr.cachedReactions()).toEqual([WITH_VIEWER])
  expect(pendingPRCommentReactions.size).toBe(0)
})

it('overlays a pending reaction on a read, then removes only the viewer when the write fails', async () => {
  const pr = await openPullRequest()
  const write = Promise.withResolvers<boolean>()
  pr.setPRCommentReaction.mockReturnValueOnce(write.promise)

  const reacting = pr.react()
  pr.prComments.mockResolvedValueOnce(commentsWith({ ...OTHER_USER, count: 4 }))
  await pr.read({ force: true })
  expect(pr.cachedReactions()).toEqual([{ content: '+1', count: 5, viewerHasReacted: true }])

  write.resolve(false)
  expect(await reacting).toBe(false)
  expect(pr.cachedReactions()).toEqual([{ content: '+1', count: 4, viewerHasReacted: false }])
  expect(pendingPRCommentReactions.size).toBe(0)
})
