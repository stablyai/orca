// @vitest-environment happy-dom
// A pasted link's first resolve may start a stopped WSL distro; a background re-run of it may not (E9).
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'

const { getRepoSlugCached, lookupByOwnerRepo } = vi.hoisted(() => ({
  getRepoSlugCached: vi.fn(
    async (_repo: unknown, _context: unknown, _cache: unknown, _options: { wake?: boolean }) => {
      throw new Error("WSL distro 'Ubuntu' is not running.")
    }
  ),
  lookupByOwnerRepo: vi.fn(async (_args: { wakeWslDistro?: boolean }) => {
    throw new Error("WSL distro 'Ubuntu' is not running.")
  })
}))
vi.mock('./smart-workspace-repo-slug', () => ({
  getRepoSlugCached,
  findMatchingRepoForSlug: async (targets: { repo: Repo; sourceContext: unknown }[]) => targets[0],
  sameSlug: () => false
}))
vi.mock('@/lib/work-items/github/github-work-item-source-lookup', () => ({
  lookupGitHubWorkItemByOwnerRepoForSource: lookupByOwnerRepo,
  lookupGitHubWorkItemForSource: vi.fn()
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))

import { useSmartWorkspaceGithubSearch } from './use-smart-workspace-github-search'

beforeEach(() => {
  getRepoSlugCached.mockClear()
  lookupByOwnerRepo.mockClear()
})

const repoRow = (): Repo => ({
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

it.each([
  ['project', () => getRepoSlugCached.mock.calls.map((call) => call[3].wake)],
  ['task-source', () => lookupByOwnerRepo.mock.calls.map(([args]) => args.wakeWslDistro)]
] as const)(
  'in %s mode wakes the first resolve and not a re-run after it was refused',
  async (mode, wakes) => {
    const setGithubLoading = vi.fn()
    const foundation = (row: Repo) => ({
      debouncedQuery: 'https://github.com/sample-org/sample-repo/issues/12',
      disabled: false,
      handledCrossRepoUrlRef: { current: null },
      repoSlugCacheRef: { current: new Map() },
      crossRepoSwitchTarget: mode,
      repoBackedSearchTargets: [{ repo: row, githubSourceContext: null }],
      selectedRepo: row,
      githubSourceContext: null,
      repos: [row],
      getCachedWorkItems: vi.fn(),
      fetchWorkItems: vi.fn(),
      fetchWorkItemsAcrossRepos: vi.fn(),
      setGithubItems: vi.fn(),
      setGithubLoading,
      setCrossRepoPrompt: vi.fn()
    })
    const view = renderHook(
      ({ row }: { row: Repo }) =>
        useSmartWorkspaceGithubSearch({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link branch reads only these fields.
          foundation: foundation(row) as unknown as Parameters<
            typeof useSmartWorkspaceGithubSearch
          >[0]['foundation'],
          sourceQueryWithinLimit: true,
          shouldQueryGithub: true
        }),
      { initialProps: { row: repoRow() } }
    )
    await waitFor(() => expect(setGithubLoading).toHaveBeenLastCalledWith(false))

    // The store rewrote the repo row: the effect re-runs for the same link.
    view.rerender({ row: repoRow() })
    await waitFor(() => expect(wakes()[1]).toBeDefined())
    expect(wakes()).toEqual([true, false])
  }
)
