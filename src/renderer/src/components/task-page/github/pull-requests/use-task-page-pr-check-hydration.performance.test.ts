// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { StrictMode, useCallback, useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { GITHUB_COMPLETE_PR_CHECK_OBSERVATION_CAPABILITY } from '../../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import * as lookup from '@/lib/work-items/github/github-work-item-source-lookup'
import type { TaskPageGroups } from '../../task-page-groups'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { patchTaskPageGitHubWorkItemPages } from '../mutations/task-page-github-work-item-mutation-pages'
import { useTaskPagePRCheckHydration } from './use-task-page-pr-check-hydration'

// Tasks Author filter regression: row hydration must leave capacity for the next list and count.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only id and path from this fixture.
const repo = { id: 'repo-1', path: '/repo' } as Repo
const checks: PRCheckDetail[] = [
  { name: 'ci', status: 'completed', conclusion: 'success', url: null }
]
const unfinished = new Set<() => void>()

function row(number: number): GitHubWorkItem {
  return {
    id: `pr-${number}`,
    type: 'pr',
    number,
    title: 'Fix',
    state: 'open',
    url: `https://github.com/acme/widgets/pull/${number}`,
    labels: [],
    updatedAt: '2026-12-07T00:00:00Z',
    author: 'octo',
    repoId: repo.id,
    headSha: `head-${number}`
  }
}

function renderHydration(fetchPRChecks: AppState['fetchPRChecks'], rows: GitHubWorkItem[]) {
  useAppStore.setState({ fetchPRChecks })
  return renderHook(
    () => {
      const [pages, setPages] = useState<(GitHubWorkItem[] | null)[]>([rows])
      const [query, setQuery] = useState('is:pr is:open')
      const [refreshNonce, setRefreshNonce] = useState(0)
      const paginationGenerationRef = useRef(0)
      // Like the task page: every filter change or refresh bumps the nonce and lands rows without checks.
      const landQuery = (search: string, next: GitHubWorkItem[]) => {
        paginationGenerationRef.current += 1
        setQuery(search)
        setRefreshNonce((current) => current + 1)
        setPages([next])
      }
      const patchTaskPageWorkItemRows = useCallback(
        (
          key: Parameters<typeof patchTaskPageGitHubWorkItemPages>[1],
          patch: Partial<GitHubWorkItem>,
          shouldPatch?: (item: GitHubWorkItem) => boolean
        ) =>
          setPages((current) => patchTaskPageGitHubWorkItemPages(current, key, patch, shouldPatch)),
        []
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the fields read by this composed hook.
      const groups = {
        repoCatalog: { repos: [repo], workItemsInvalidationNonce: 0 },
        repoScope: { selectedRepos: [repo] },
        sourceState: { taskSource: 'github' },
        resumeState: {},
        githubModeState: { githubMode: 'items' },
        githubSearch: { appliedTaskSearch: query },
        githubPages: { paginationGenerationRef },
        githubLoad: { selectedReposKey: repo.id, taskRefreshNonce: refreshNonce },
        githubSources: { patchTaskPageWorkItemRows }
      } as unknown as TaskPageGroups
      const demand = useTaskPagePRCheckHydration(groups, pages[0] ?? [], true)
      return { rows: pages[0] ?? [], setPages, setQuery, landQuery, demand }
    },
    { wrapper: StrictMode }
  )
}

afterEach(async () => {
  cleanup()
  await act(async () => {
    unfinished.forEach((finish) => finish())
    unfinished.clear()
  })
  setLocalRuntimeCapabilitiesForTests(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each(['legacy', 'modern'] as const)(
  'bounds %s reads and eventually hydrates eager and visible demand',
  async (route) => {
    setLocalRuntimeCapabilitiesForTests(
      route === 'modern' ? [GITHUB_COMPLETE_PR_CHECK_OBSERVATION_CAPABILITY] : []
    )
    const pending: (() => void)[] = []
    let active = 0
    let peak = 0
    const read = async (number: number) => {
      active++
      peak = Math.max(peak, active)
      try {
        await new Promise<void>((resolve) => {
          unfinished.add(resolve)
          pending.push(() => {
            unfinished.delete(resolve)
            resolve()
          })
        })
        return {
          ...row(number),
          checksSummary: {
            state: 'success' as const,
            total: 1,
            passed: 1,
            failed: 0,
            pending: 0,
            neutral: 0
          }
        }
      } finally {
        active--
      }
    }
    vi.spyOn(lookup, 'lookupGitHubWorkItemByOwnerRepoForSource').mockImplementation((args) =>
      read(args.number)
    )
    const fetchPRChecks = vi.fn(async (_path: string, number: number) => {
      await read(number)
      return checks
    })
    const rows = Array.from({ length: 24 }, (_, index) => row(index + 1))
    const { result } = renderHydration(fetchPRChecks, rows)
    await act(async () => {})
    expect(active).toBe(2)
    act(() => result.current.demand(rows[23]))
    let settled = 0
    while (settled < pending.length) {
      await act(async () => pending[settled++]())
    }
    expect(peak).toBe(2)
    expect(pending).toHaveLength(21)
    expect(result.current.rows.slice(0, 20).map((item) => item.checksSummary?.state)).toEqual(
      Array(20).fill('success')
    )
    expect(result.current.rows[23].checksSummary?.state).toBe('success')
  }
)

// #63047: a PR head's checks do not depend on the filter that listed it; only a same-query refresh re-reads.
it('replays fresh check reads across filter changes and re-reads on a same-query refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  setLocalRuntimeCapabilitiesForTests([GITHUB_COMPLETE_PR_CHECK_OBSERVATION_CAPABILITY])
  const reads = vi
    .spyOn(lookup, 'lookupGitHubWorkItemByOwnerRepoForSource')
    .mockImplementation(async (args) => ({
      ...row(args.number),
      checksSummary: {
        state: 'success' as const,
        total: 1,
        passed: 1,
        failed: 0,
        pending: 0,
        neutral: 0
      }
    }))
  const { result } = renderHydration(vi.fn(), [row(1), row(2)])
  await act(async () => {})
  expect(reads).toHaveBeenCalledTimes(2)

  for (const search of ['is:pr is:open draft:false', 'is:pr is:open']) {
    vi.advanceTimersByTime(5_000)
    act(() => result.current.landQuery(search, [row(1), row(2)]))
    await act(async () => {})
  }
  expect(reads).toHaveBeenCalledTimes(2)
  expect(result.current.rows.map((item) => item.checksSummary?.state)).toEqual([
    'success',
    'success'
  ])

  act(() => result.current.landQuery('is:pr is:open', [row(1), row(2)]))
  await act(async () => {})
  expect(reads).toHaveBeenCalledTimes(4)
})

it('drops queued old-filter reads while list and count run, retaining sent permits across remount', async () => {
  setLocalRuntimeCapabilitiesForTests([])
  const hostSlots = new PrioritySemaphore(4)
  const pending: { number: number; finish: () => void }[] = []
  const fetchPRChecks = vi.fn(async (_path: string, number: number) => {
    const release = await hostSlots.acquire(0)
    try {
      await new Promise<void>((resolve) => {
        unfinished.add(resolve)
        pending.push({
          number,
          finish: () => {
            unfinished.delete(resolve)
            resolve()
          }
        })
      })
      return checks
    } finally {
      release()
    }
  })
  const first = renderHydration(
    fetchPRChecks,
    Array.from({ length: 20 }, (_, index) => row(index + 1))
  )
  await act(async () => {})
  expect(pending.map((read) => read.number)).toEqual([1, 2])
  act(() => {
    first.result.current.setQuery('is:pr is:open author:@me')
    first.result.current.setPages([[]])
  })
  let listGranted = false
  let countGranted = false
  const list = hostSlots.acquire(0).then((release) => {
    listGranted = true
    release()
    first.result.current.setPages([[row(99)]])
  })
  const count = hostSlots.acquire(0).then((release) => {
    countGranted = true
    release()
  })
  await act(async () => {})
  expect([listGranted, countGranted]).toEqual([true, true])
  await act(async () => {
    await Promise.all([list, count])
  })
  expect(first.result.current.rows.map((item) => item.number)).toEqual([99])
  expect(pending.map((read) => read.number)).toEqual([1, 2])
  first.unmount()
  const next = renderHydration(fetchPRChecks, [row(100)])
  await act(async () => {})
  expect(pending.map((read) => read.number)).toEqual([1, 2])
  await act(async () => pending[1].finish())
  expect(pending.map((read) => read.number)).toEqual([1, 2, 100])
  await act(async () => {
    pending[0].finish()
    pending[2].finish()
  })
  expect(next.result.current.rows[0].checksSummary?.state).toBe('success')
})
