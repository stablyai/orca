import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ListWorkItemsResult } from '../../../../../shared/github/work-items/work-item-types'

const initial = useAppStore.getState()
const QUERY = 'is:issue is:open'
const LIMIT = 3
const repo: Repo = {
  id: 'r',
  path: '/work/r',
  displayName: 'r',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git',
  executionHostId: 'local',
  issueSourcePreference: 'origin'
}
const source = { owner: 'me', repo: 'r' }
const emptyPage: ListWorkItemsResult<never> = {
  items: [],
  sources: { issues: source, prs: source, originCandidate: source, upstreamCandidate: null }
}

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

it('counts only after a forced list that queued behind a weaker one', async () => {
  const replies: (() => void)[] = []
  const listWorkItems = vi.fn(() => {
    const { promise, resolve } = Promise.withResolvers<typeof emptyPage>()
    replies.push(() => resolve(emptyPage))
    return promise
  })
  const countWorkItems = vi.fn(async () => 0)
  vi.stubGlobal('window', { api: { gh: { listWorkItems, countWorkItems } } })
  useAppStore.setState({ repos: [repo] })
  const store = useAppStore.getState()
  // Load the count actions first so the calls below run in dispatch order, as on the Tasks page.
  await store.countWorkItemsAcrossRepos([], QUERY, LIMIT)

  void store.fetchWorkItems(repo.id, repo.path, LIMIT, QUERY)
  const forced = store.fetchWorkItems(repo.id, repo.path, LIMIT, QUERY, {
    force: true,
    noCache: true
  })
  const counted = store.countWorkItemsAcrossRepos(
    [{ repoId: repo.id, path: repo.path }],
    QUERY,
    LIMIT
  )
  await vi.waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(1))
  replies[0]()
  await vi.waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(2))
  // The weak reply fills main's count cache with what the forced read is about to replace.
  expect(countWorkItems).not.toHaveBeenCalled()

  replies[1]()
  await Promise.all([forced, counted])
  expect(countWorkItems).toHaveBeenCalledTimes(1)
})
