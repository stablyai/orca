import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PRComment } from '#shared/github/comments/comment-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { inflightCommentsRequests } from '../requests/request-coordination'

afterEach(() => vi.unstubAllGlobals())

const comment = (id: number, body: string): PRComment => ({
  id,
  author: 'sam',
  authorAvatarUrl: '',
  body,
  createdAt: `2026-12-16T09:00:0${id}Z`,
  url: `https://github.com/acme/app/pull/42#issuecomment-${id}`
})
const OLD = [comment(1, 'first'), comment(2, 'second')]

async function setup() {
  const prComments = vi.fn(async () => OLD)
  const addIssueComment = async ({ body }: { body: string }) => ({
    ok: true,
    comment: comment(3, body)
  })
  vi.stubGlobal('window', { api: { gh: { prComments, addIssueComment } } })
  const store = createTestStore()
  store.setState({ repos: [TEST_REPO] })
  const options = { repoId: TEST_REPO.id }
  const patch = (updater: (entries: PRComment[]) => PRComment[]) =>
    store.getState().patchCachedPRComments(TEST_REPO.path, 42, updater, options)
  const read = () =>
    store.getState().readPRComments(TEST_REPO.path, 42, { ...options, userRefresh: true })
  await read()
  return {
    holdRead: async () => {
      const reply = Promise.withResolvers<PRComment[]>()
      const started = Promise.withResolvers<void>()
      prComments.mockImplementationOnce(() => (started.resolve(), reply.promise))
      const done = read()
      await started.promise
      return { reply, done }
    },
    post: (body: string) =>
      store.getState().addPRConversationComment(TEST_REPO.path, 42, body, options),
    edit: (id: number, body: string) =>
      patch((entries) => entries.map((entry) => (entry.id === id ? { ...entry, body } : entry))),
    remove: (id: number) => patch((entries) => entries.filter((entry) => entry.id !== id)),
    clearSaved: () => store.getState().refreshAllGitHub(),
    serve: (comments: PRComment[]) => prComments.mockResolvedValue(comments),
    saved: () => Object.values(store.getState().commentsCache)[0]?.data ?? null
  }
}
const bodies = (comments: PRComment[] | null) => comments?.map((entry) => entry.body)

describe('a comments read replaced by a refresh', () => {
  it.each([1, 2])('does not bring back a deleted post after %d refreshes', async (refreshes) => {
    const { holdRead, post, remove } = await setup()
    const replaced = await holdRead()
    await post('mine')
    remove(3)
    let latest = await holdRead()
    for (let i = 1; i < refreshes; i += 1) {
      latest = await holdRead()
    }
    latest.reply.resolve(OLD)
    expect(bodies(await latest.done)).toEqual(['first', 'second'])
    replaced.reply.resolve(OLD)
    expect(bodies(await replaced.done)).toEqual(['first', 'second'])
  })

  it('keeps an edit to a post made after the saved list was cleared', async () => {
    const { holdRead, post, edit, clearSaved } = await setup()
    await holdRead()
    clearSaved()
    await post('mine')
    edit(3, 'mine, edited')
    const refresh = await holdRead()
    refresh.reply.resolve([...OLD, comment(3, 'mine, edited')])
    expect(bodies(await refresh.done)).toEqual(['first', 'second', 'mine, edited'])
  })

  it('shows the first answer with every later change when both refreshes fail', async () => {
    const { holdRead, edit, remove, clearSaved } = await setup()
    clearSaved()
    const reads = [await holdRead()]
    edit(1, 'first, edited')
    reads.push(await holdRead())
    remove(2)
    reads.push(await holdRead())
    reads[1].reply.reject(new Error('offline'))
    reads[2].reply.reject(new Error('offline'))
    reads[0].reply.resolve(OLD)
    for (const { done } of reads) {
      expect(bodies(await done)).toEqual(['first, edited'])
    }
  })

  it.each([1, 2])('shows a newer edit from GitHub after %d refreshes', async (refreshes) => {
    const { holdRead, edit } = await setup()
    await holdRead()
    edit(1, 'mine')
    let latest = await holdRead()
    for (let i = 1; i < refreshes; i += 1) {
      latest = await holdRead()
    }
    latest.reply.resolve([comment(1, 'theirs, newer'), OLD[1]])
    expect(bodies(await latest.done)).toEqual(['theirs, newer', 'second'])
  })

  it('does not save an answer that lands after its read was dropped', async () => {
    const { holdRead, saved } = await setup()
    const dropped = await holdRead()
    inflightCommentsRequests.clear()
    const current = await holdRead()
    current.reply.resolve([comment(1, 'new account')])
    await current.done
    dropped.reply.resolve([comment(1, 'old account')])
    expect(bodies(await dropped.done)).toEqual(['new account'])
    expect(bodies(saved())).toEqual(['new account'])
  })

  it.each(['answers', 'fails'])(
    'does not bring back a comment deleted before the saved list was cleared when it %s last',
    async (ending) => {
      const { holdRead, remove, clearSaved, serve } = await setup()
      const late = await holdRead()
      const refresh = await holdRead()
      refresh.reply.resolve(OLD)
      await refresh.done
      remove(2)
      serve([OLD[0]])
      clearSaved()
      if (ending === 'answers') {
        late.reply.resolve(OLD)
      } else {
        late.reply.reject(new Error('offline'))
      }
      expect(bodies(await late.done)).toEqual(['first'])
    }
  )

  it('waits for the newer list when it fails first', async () => {
    const { holdRead, clearSaved } = await setup()
    clearSaved()
    const failed = await holdRead()
    const refresh = await holdRead()
    failed.reply.reject(new Error('offline'))
    await Promise.allSettled([failed.reply.promise])
    setTimeout(() => refresh.reply.resolve(OLD))
    expect(bodies(await failed.done)).toEqual(['first', 'second'])
  })
})
