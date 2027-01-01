import { expect, it } from 'vitest'
import {
  appendMobileGitHistoryPage,
  fetchMobileGitHistory,
  readNextMobileGitHistoryPage
} from './mobile-git-history'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

it('replaces stale commit history when HEAD moves backwards between pages', async () => {
  function page(revision: string, skip: number, ids: string[], hasMore: boolean) {
    return {
      currentRef: { revision },
      branch: { baseRef: { name: 'main', revision: 'base' }, ahead: 3, behind: 0, unpushed: 3 },
      items: ids.map((id) => ({ id, parentIds: [] })),
      skip,
      hasMore
    }
  }

  let headMoved = false
  const client: UnvalidatedRpcRequestPort = {
    sendRequest: async (_method, params) => {
      const skip = params && typeof params === 'object' && 'skip' in params ? params.skip : null
      const result = !headMoved
        ? page('fifth', 0, ['fifth', 'fourth', 'third'], true)
        : skip === 0
          ? page('third', 0, ['third', 'second', 'first'], false)
          : page('third', 3, [], false)
      return { id: 'history', ok: true, result }
    }
  }
  const readPage = (skip: number) =>
    fetchMobileGitHistory(client, 'worktree', { baseRef: 'refs/heads/main', skip })
  const first = appendMobileGitHistoryPage(null, await readPage(0))
  headMoved = true

  const next = await readNextMobileGitHistoryPage(first, readPage, () => true)
  expect(next?.items.map(({ id }) => id)).toEqual(['third', 'second', 'first'])
  expect(next?.hasMore).toBe(false)
})

// Why: a push between pages leaves HEAD unchanged, so cached rows kept showing pushed commits as not pushed.
it('refreshes cached push status when a push lands between history pages', async () => {
  let pushed = false
  const readPage = async (skip: number) => ({
    currentRef: { revision: 'third' },
    branch: {
      baseRef: { name: 'main', revision: 'base' },
      ahead: 3,
      behind: 0,
      unpushed: pushed ? 0 : 1
    },
    items: (skip === 0 ? ['third', 'second'] : ['first']).map((id) => ({
      id,
      parentIds: [],
      pushed: id !== 'third' || pushed
    })),
    skip,
    hasMore: skip === 0
  })
  const first = appendMobileGitHistoryPage(null, await readPage(0))
  pushed = true

  let next = await readNextMobileGitHistoryPage(first, readPage, () => true)
  if (next?.hasMore) {
    next = await readNextMobileGitHistoryPage(next, readPage, () => true)
  }

  expect(next?.items.map(({ id, pushed }) => ({ id, pushed }))).toEqual([
    { id: 'third', pushed: true },
    { id: 'second', pushed: true },
    { id: 'first', pushed: true }
  ])
  expect(next?.hasMore).toBe(false)
})

// Why: when HEAD advanced between pages, the new commits were dropped and paging never brought them back.
it('keeps commits added on top of HEAD between history pages', async () => {
  let head = 'C'
  const parents: Record<string, string> = { D: 'C', C: 'B', B: 'A', A: 'M' }
  const readPage = async (skip: number) => ({
    currentRef: { revision: head },
    branch: {
      baseRef: { name: 'main', revision: 'M' },
      ahead: head === 'D' ? 4 : 3,
      behind: 0,
      unpushed: head === 'D' ? 1 : 0
    },
    items: (skip === 0 ? [head, parents[head]!] : ['B', 'A']).map((id) => ({
      id,
      parentIds: [parents[id]!],
      pushed: id !== 'D'
    })),
    skip,
    hasMore: skip === 0
  })
  const first = appendMobileGitHistoryPage(null, await readPage(0))
  head = 'D'

  const next = await readNextMobileGitHistoryPage(first, readPage, () => true)

  expect(next?.items.map(({ id }) => id)).toEqual(['D', 'C', 'B', 'A'])
  expect(next?.headRevision).toBe('D')
  expect(next?.nextSkip).toBe(4)
  expect(next?.hasMore).toBe(false)
})
