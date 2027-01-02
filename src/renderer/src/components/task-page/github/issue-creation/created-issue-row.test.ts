import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Repo } from '#shared/repository/repo-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { getTaskPageGitHubRepoArgs } from '../../task-page-source-context'
import { addCreatedIssueToSavedList, fillInCreatedIssue } from './created-issue-row'

const QUERY = 'is:issue is:open'
const LIMIT = 36

const makeRepo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/tmp/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git',
  ...extra
})

const makeIssue = (
  repoId: string,
  number: number,
  extra: Partial<GitHubWorkItem> = {}
): GitHubWorkItem => ({
  id: `issue:${number}`,
  repoId,
  type: 'issue',
  number,
  title: `Issue ${number}`,
  state: 'open',
  url: `https://github.com/acme/${repoId}/issues/${number}`,
  labels: [],
  assignees: [],
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, number)).toISOString(),
  updatedAt: '2026-01-01T00:00:00Z',
  author: null,
  ...extra
})

const answer = (repoId: string, numbers: number[]) => {
  const source = { owner: 'acme', repo: repoId }
  return {
    items: numbers.map((number) => makeIssue(repoId, number)),
    sources: { issues: source, prs: source, originCandidate: source, upstreamCandidate: null }
  }
}

const alpha = makeRepo('alpha')
const beta = makeRepo('beta')
const alphaOnSsh = makeRepo('alpha', { connectionId: 'box', executionHostId: 'ssh:box' })
const created = makeIssue('alpha', 50, { namedBySearch: true })
const listWorkItems = vi.fn<(args: { repoId: string }) => Promise<unknown>>()

const fetchList = (repos: Repo[], force = false) =>
  useAppStore
    .getState()
    .fetchWorkItemsAcrossRepos(getTaskPageGitHubRepoArgs(repos, new Set()), LIMIT, 72, QUERY, {
      force
    })

const savedList = (repo: Repo) =>
  useAppStore
    .getState()
    .getCachedWorkItems(
      repo.id,
      LIMIT,
      QUERY,
      repo.path,
      getTaskPageRepoSourceContext(repo, 'github')
    )

beforeEach(() => {
  listWorkItems.mockReset()
  vi.stubGlobal(
    'window',
    Object.assign(globalThis.window ?? {}, { api: { gh: { listWorkItems } } })
  )
  useAppStore.setState({ repos: [alpha, beta, alphaOnSsh], workItemsCache: {} })
})

it('keeps a created issue that search does not return yet, in its own list only (#98799)', async () => {
  const fullPage = Array.from({ length: LIMIT }, (_, index) => LIMIT - index)
  listWorkItems.mockImplementation(async ({ repoId }) =>
    answer(repoId, repoId === 'alpha' ? fullPage : [3])
  )
  await fetchList([alpha, beta])
  await fetchList([alphaOnSsh])
  const otherLists = [savedList(beta), savedList(alphaOnSsh)]

  expect(addCreatedIssueToSavedList(created, alpha, LIMIT, QUERY)).toBe(true)
  expect(addCreatedIssueToSavedList(created, alpha, LIMIT, QUERY)).toBe(true)

  expect(savedList(alpha)?.map((item) => item.number)).toEqual([50, ...fullPage])
  expect([savedList(beta), savedList(alphaOnSsh)]).toEqual(otherLists)
})

it('never makes a list holding only the created issue', () => {
  expect(addCreatedIssueToSavedList(created, alpha, LIMIT, QUERY)).toBe(false)
  expect(useAppStore.getState().workItemsCache).toEqual({})
})

it.each(['answers', 'fails and shows its saved list'])(
  'keeps a created issue when its repo %s before a slower repo does',
  async (alphaOutcome) => {
    const slowBeta = Promise.withResolvers<unknown>()
    listWorkItems.mockImplementation(async () => answer('alpha', [1]))
    await fetchList([alpha])
    listWorkItems.mockImplementation(({ repoId }) => {
      if (repoId === 'beta') {
        return slowBeta.promise
      }
      return alphaOutcome === 'answers'
        ? Promise.resolve(answer('alpha', [2, 1]))
        : Promise.reject(new Error('offline'))
    })

    const loading = fetchList([alpha, beta], true)
    const alphaRows = alphaOutcome === 'answers' ? [2, 1] : [1]
    await vi.waitFor(() => {
      expect(listWorkItems).toHaveBeenCalledTimes(3)
      expect(savedList(alpha)?.map((item) => item.number)).toEqual(alphaRows)
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    addCreatedIssueToSavedList(created, alpha, LIMIT, QUERY)
    slowBeta.resolve(answer('beta', [9]))

    expect((await loading)?.items.map((item) => item.number)).toEqual([50, 9, ...alphaRows])
  }
)

it("keeps a created issue through its own repo's older answer, but not the next one", async () => {
  listWorkItems.mockResolvedValue(answer('alpha', [1]))
  await fetchList([alpha])
  const slowAlpha = Promise.withResolvers<unknown>()
  listWorkItems.mockReturnValue(slowAlpha.promise)
  const loading = fetchList([alpha], true)
  await vi.waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(2))
  addCreatedIssueToSavedList(created, alpha, LIMIT, QUERY)
  slowAlpha.resolve(answer('alpha', [2, 1]))

  expect((await loading)?.items.map((item) => item.number)).toEqual([50, 2, 1])
  expect(savedList(alpha)?.map((item) => item.number)).toEqual([50, 2, 1])

  listWorkItems.mockResolvedValue(answer('alpha', [2, 1]))
  expect((await fetchList([alpha], true))?.items.map((item) => item.number)).toEqual([2, 1])
})

it('keeps a created issue when its repo was still waiting for a turn to load', async () => {
  const repos = Array.from({ length: 9 }, (_, index) => makeRepo(`queued-${index}`))
  const last = repos[8]
  useAppStore.setState({ repos })
  listWorkItems.mockImplementation(async ({ repoId }) => answer(repoId, [1]))
  await fetchList(repos)
  const release = Promise.withResolvers<void>()
  listWorkItems.mockClear()
  listWorkItems.mockImplementation(async ({ repoId }) => {
    await release.promise
    return answer(repoId, [1])
  })

  const loading = fetchList(repos, true)
  await vi.waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(8))
  expect(listWorkItems.mock.calls.map(([args]) => args.repoId)).not.toContain(last.id)
  addCreatedIssueToSavedList(makeIssue(last.id, 50, { namedBySearch: true }), last, LIMIT, QUERY)
  release.resolve()

  expect((await loading)?.items[0]).toMatchObject({ repoId: last.id, number: 50 })
  expect(savedList(last)?.map((item) => item.number)).toEqual([50, 1])
})

it("returns GitHub's rows, not edits saved while a slower repo loads", async () => {
  const slowBeta = Promise.withResolvers<unknown>()
  listWorkItems.mockImplementation(async ({ repoId }) =>
    repoId === 'beta' ? slowBeta.promise : answer(repoId, [1])
  )
  const loading = fetchList([alpha, beta])
  await vi.waitFor(() => expect(savedList(alpha)).toHaveLength(1))
  useAppStore.getState().patchWorkItem('issue:1', { state: 'closed' }, 'alpha')
  slowBeta.resolve(answer('beta', []))

  expect((await loading)?.items.map((item) => item.state)).toEqual(['open'])
  expect(savedList(alpha)?.[0].state).toBe('closed')
})

it('fills in a created issue without touching the same number from another source', async () => {
  const originIssue = makeIssue('alpha', 50, {
    url: 'https://github.com/me/alpha/issues/50',
    author: 'origin-author'
  })
  listWorkItems.mockResolvedValue({ ...answer('alpha', []), items: [originIssue] })
  await useAppStore.getState().fetchWorkItems('alpha', alpha.path, LIMIT, 'is:issue')
  listWorkItems.mockResolvedValue(answer('alpha', [1]))
  await fetchList([alpha])
  addCreatedIssueToSavedList(created, alpha, LIMIT, QUERY)

  fillInCreatedIssue(created, { ...created, author: 'me' }, undefined)

  expect(savedList(alpha)?.[0].author).toBe('me')
  const originList = useAppStore
    .getState()
    .getCachedWorkItems('alpha', LIMIT, 'is:issue', alpha.path)
  expect(originList?.[0].author).toBe('origin-author')
})
