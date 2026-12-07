// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { useCallback, useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { TaskPageJiraCreationMetadataModel } from '../../jira/creation/use-task-page-jira-creation-metadata'
import { patchTaskPageGitHubWorkItemPages } from '../mutations/task-page-github-work-item-mutation-pages'
import { useAppStore } from '@/store/index'
import {
  prChecksCacheSuffix,
  sourceScopedRepoCacheKey
} from '@/store/github/cache/cache-identity'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { useTaskPagePRCheckHydration } from './use-task-page-pr-check-hydration'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and path to route the read.
const repo = { id: 'repo-1', path: '/repo', displayName: 'repo' } as Repo

function searchRow(): GitHubWorkItem {
  return {
    id: 'pr-7',
    type: 'pr',
    number: 7,
    title: 'Fix',
    state: 'open',
    url: 'https://github.com/acme/widgets/pull/7',
    labels: [],
    updatedAt: '2026-11-30T00:00:00Z',
    author: 'octo',
    repoId: repo.id,
    headSha: 'abc123',
    branchName: 'fix'
  }
}

afterEach(() => {
  useAppStore.setState({ checksCache: {} })
  vi.restoreAllMocks()
})

function renderHydrationHook(fetchPRChecks: ReturnType<typeof vi.fn>) {
  return renderHook(() => {
    const [pages, setPages] = useState<(GitHubWorkItem[] | null)[]>([[searchRow()]])
    const paginationGenerationRef = useRef(0)
    const patchTaskPageWorkItemRows = useCallback(
      (
        key: { id: string; repoId: string },
        patch: Partial<GitHubWorkItem>,
        shouldPatch?: (item: GitHubWorkItem) => boolean
      ) =>
        setPages((current) => patchTaskPageGitHubWorkItemPages(current, key, patch, shouldPatch)),
      []
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields of the composed task-page model.
    const model = {
      repos: [repo],
      selectedRepos: [repo],
      selectedReposKey: repo.id,
      taskRefreshNonce: 0,
      workItemsInvalidationNonce: 0,
      appliedTaskSearch: 'is:pr is:open',
      paginationGenerationRef,
      fetchPRChecks,
      taskSource: 'github',
      githubMode: 'items',
      patchTaskPageWorkItemRows
    } as unknown as TaskPageJiraCreationMetadataModel
    useTaskPagePRCheckHydration(model, pages[0] ?? [], true)
    return { row: pages[0]?.[0], setPages }
  })
}

// #53448: a list landing swaps in search rows without checks; the row must get its checks back.
it('restores checks when the list replaces a row that had them', async () => {
  const fetchPRChecks = vi.fn(async () => [
    { name: 'ci', status: 'completed', conclusion: 'success', url: null }
  ])
  const { result } = renderHydrationHook(fetchPRChecks)

  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('success'))
  act(() => result.current.setPages([[searchRow()]]))
  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('success'))
  expect(fetchPRChecks).toHaveBeenCalledTimes(1)
})

// STA-20677: same-head CI status changes; a replay past the checks TTL must re-read, not restore stale green.
it('re-reads instead of replaying a stored summary older than the checks TTL', async () => {
  const realNow = Date.now.bind(Date)
  let clockSkewMs = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockSkewMs)
  const fetchPRChecks = vi
    .fn(async () => [{ name: 'ci', status: 'completed', conclusion: 'failure', url: null }])
    .mockResolvedValueOnce([{ name: 'ci', status: 'completed', conclusion: 'success', url: null }])
  const { result } = renderHydrationHook(fetchPRChecks)

  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('success'))
  clockSkewMs = 61_000
  act(() => result.current.setPages([[searchRow()]]))
  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('failure'))
  expect(fetchPRChecks).toHaveBeenCalledTimes(2)
})

// An empty detail list means checks may not have started; replays honor its shorter 10s TTL.
it('re-reads an empty summary after the empty-list TTL instead of the full checks TTL', async () => {
  const realNow = Date.now.bind(Date)
  let clockSkewMs = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockSkewMs)
  const fetchPRChecks = vi
    .fn(async () => [{ name: 'ci', status: 'completed', conclusion: 'success', url: null }])
    .mockResolvedValueOnce([])
  const { result } = renderHydrationHook(fetchPRChecks)

  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('none'))
  clockSkewMs = 11_000
  act(() => result.current.setPages([[searchRow()]]))
  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('success'))
  expect(fetchPRChecks).toHaveBeenCalledTimes(2)
})

// STA-20855: preserve the original cache fetchedAt so a legacy cache hit does not restart the 60s replay TTL.
it('preserves aged checksCache fetchedAt instead of extending replay TTL to 120s', async () => {
  const realNow = Date.now.bind(Date)
  let clockSkewMs = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockSkewMs)
  const item = searchRow()
  const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
  const cacheKey = sourceScopedRepoCacheKey(
    repo.path,
    repo.id,
    prChecksCacheSuffix(item.number, item.prRepo, item.headSha),
    undefined,
    undefined,
    undefined,
    sourceContext,
    true
  )
  const agedChecks: PRCheckDetail[] = [
    { name: 'ci', status: 'completed', conclusion: 'success', url: null }
  ]
  useAppStore.setState({
    checksCache: {
      [cacheKey]: {
        data: agedChecks,
        fetchedAt: realNow() - 50_000,
        headSha: item.headSha
      }
    }
  })

  const fetchPRChecks = vi
    .fn(async (): Promise<PRCheckDetail[]> => [
      { name: 'ci', status: 'completed', conclusion: 'failure', url: null }
    ])
    .mockResolvedValueOnce(agedChecks)
  const { result } = renderHydrationHook(fetchPRChecks)

  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('success'))
  // Only 15s later (65s since original fetch): must re-read rather than replaying stale green.
  clockSkewMs = 15_000
  act(() => result.current.setPages([[searchRow()]]))
  await waitFor(() => expect(result.current.row?.checksSummary?.state).toBe('failure'))
  expect(fetchPRChecks).toHaveBeenCalledTimes(2)
})

it('requests throwOnError so failed legacy fetches do not cache or patch error fallbacks', async () => {
  const fetchPRChecks = vi.fn(async () => {
    throw new Error('network error')
  })
  const { result } = renderHydrationHook(fetchPRChecks)

  await waitFor(() => expect(fetchPRChecks).toHaveBeenCalledTimes(1))
  expect(fetchPRChecks).toHaveBeenCalledWith(
    repo.path,
    7,
    'fix',
    'abc123',
    null,
    expect.objectContaining({ throwOnError: true })
  )
  expect(result.current.row?.checksSummary).toBeUndefined()
})
