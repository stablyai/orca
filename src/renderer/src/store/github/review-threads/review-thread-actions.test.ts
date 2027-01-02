import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PRComment } from '#shared/github/comments/comment-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'

afterEach(() => vi.unstubAllGlobals())

const comment = (threadId: string, isResolved: boolean): PRComment => ({
  id: threadId === 'thread-1' ? 102 : 103,
  author: 'sam',
  authorAvatarUrl: '',
  body: 'Rename this',
  createdAt: '2026-12-16T09:00:00Z',
  url: 'https://github.com/acme/app/pull/42#discussion_r102',
  threadId,
  path: 'src/app.ts',
  line: 12,
  isResolved
})
const thread = (isResolved: boolean) => [comment('thread-1', isResolved)]

function setup(loaded: PRComment[]) {
  const save = Promise.withResolvers<boolean>()
  const prComments = vi.fn(async () => loaded)
  vi.stubGlobal('window', { api: { gh: { prComments, resolveReviewThread: () => save.promise } } })
  const store = createTestStore()
  store.setState({ repos: [TEST_REPO] })
  const options = { repoId: TEST_REPO.id }
  return {
    save,
    read: () => store.getState().fetchPRComments(TEST_REPO.path, 42, { ...options, force: true }),
    holdRead: () => {
      const reply = Promise.withResolvers<PRComment[]>()
      prComments.mockReturnValueOnce(reply.promise)
      return reply
    },
    resolve: (resolved: boolean, threadId = 'thread-1') =>
      store.getState().resolveReviewThread(TEST_REPO.path, 42, threadId, resolved, options),
    shown: () => Object.values(store.getState().commentsCache)[0]?.data?.map((c) => c.isResolved),
    saved: () => Object.values(store.getState().commentsCache)[0]?.data?.[0].isResolved
  }
}

describe.each([true, false])('changing a review thread to resolved=%s during a read', (next) => {
  it('keeps the change when the older read lands after the save', async () => {
    const { save, read, holdRead, resolve, saved } = setup(thread(!next))
    await read()
    const reply = holdRead()
    const reading = read()
    const saving = resolve(next)
    save.resolve(true)
    expect(await saving).toBe(true)
    reply.resolve(thread(!next))
    expect((await reading)[0].isResolved).toBe(next)
    expect(saved()).toBe(next)
  })

  it('keeps the change when the older read lands before the save answers', async () => {
    const { save, read, holdRead, resolve, saved } = setup(thread(!next))
    await read()
    const reply = holdRead()
    const reading = read()
    const saving = resolve(next)
    reply.resolve(thread(!next))
    expect((await reading)[0].isResolved).toBe(next)
    save.resolve(true)
    expect(await saving).toBe(true)
    expect(saved()).toBe(next)
  })

  it('puts the thread back when the save fails after the first read lands', async () => {
    const { save, read, resolve, saved } = setup(thread(!next))
    const saving = resolve(next)
    await read()
    save.resolve(false)
    expect(await saving).toBe(false)
    expect(saved()).toBe(!next)
  })

  it.each([true, false])(
    'puts two refused threads back to what the newest read brought, loaded before=%s',
    async (loadedBefore) => {
      const { save, read, holdRead, resolve, shown } = setup([
        comment('thread-1', !next),
        comment('thread-2', !next)
      ])
      if (loadedBefore) {
        await read()
      }
      const saving = [resolve(next), resolve(next, 'thread-2')]
      const reply = holdRead()
      const reading = read()
      reply.resolve([comment('thread-1', next), comment('thread-2', !next)])
      await reading
      expect(shown()).toEqual([next, next])
      save.resolve(false)
      expect(await Promise.all(saving)).toEqual([false, false])
      expect(shown()).toEqual([next, !next])
    }
  )
})
