// @vitest-environment happy-dom
// A pasted link's first resolve may start a stopped WSL distro; a background re-run of it may not (E9).
import { renderHook, waitFor } from '@testing-library/react'
import { useMemo } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

const refused = () => Promise.reject(new Error("WSL distro 'Ubuntu' is not running."))
const { getRepoSlugCached, lookupByOwnerRepo } = vi.hoisted(() => ({
  getRepoSlugCached: vi.fn(
    (
      _repo: unknown,
      _context: unknown,
      _cache: unknown,
      _options: { wake?: boolean }
    ): Promise<unknown> => Promise.resolve(null)
  ),
  lookupByOwnerRepo: vi.fn(
    (_args: { number: number; wakeWslDistro?: boolean }): Promise<GitHubWorkItem | null> =>
      Promise.resolve(null)
  )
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

const link = (n: number) => `https://github.com/sample-org/sample-repo/issues/${n}`
const slugWakes = () => getRepoSlugCached.mock.calls.map((call) => call[3].wake)
const itemWakes = () => lookupByOwnerRepo.mock.calls.map(([args]) => args.wakeWslDistro === true)

beforeEach(() => {
  getRepoSlugCached.mockReset()
  getRepoSlugCached.mockImplementation(() => Promise.resolve(null))
  lookupByOwnerRepo.mockReset()
  lookupByOwnerRepo.mockImplementation(refused)
})

const repoRow = (): Repo => ({
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

// A cleared field queries nothing, so the hook goes idle rather than listing.
type Props = { query: string; row: Repo; idle?: boolean }

function render(mode: 'project' | 'task-source', query: string) {
  const setGithubLoading = vi.fn()
  const initialProps: Props = { query, row: repoRow() }
  const fixture = {
    disabled: false,
    handledCrossRepoUrlRef: { current: null },
    repoSlugCacheRef: { current: new Map() },
    crossRepoSwitchTarget: mode,
    githubSourceContext: null,
    getCachedWorkItems: vi.fn(),
    fetchWorkItems: vi.fn(),
    fetchWorkItemsAcrossRepos: vi.fn(),
    setGithubItems: vi.fn(),
    setGithubLoading,
    setCrossRepoPrompt: vi.fn()
  }
  const view = renderHook(
    function useFixture({ query: debouncedQuery, row, idle = false }: Props) {
      // Keep the repository scope stable across local failure-state renders, as the composer does.
      const repos = useMemo(() => [row], [row])
      const repoBackedSearchTargets = useMemo(
        () => [{ repo: row, githubSourceContext: null }],
        [row]
      )
      return useSmartWorkspaceGithubSearch({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link branch reads only these fields.
        foundation: {
          ...fixture,
          debouncedQuery,
          repoBackedSearchTargets,
          selectedRepo: row,
          repos
        } as unknown as Parameters<typeof useSmartWorkspaceGithubSearch>[0]['foundation'],
        sourceQueryWithinLimit: true,
        shouldQueryGithub: !idle
      })
    },
    { initialProps }
  )
  const settled = () => waitFor(() => expect(setGithubLoading).toHaveBeenLastCalledWith(false))
  return { view, settled }
}

it.each([
  ['project slug', 'project', slugWakes],
  ['project item', 'project', itemWakes],
  ['task-source item', 'task-source', itemWakes]
] as const)(
  'wakes the %s read on the first resolve and not on a re-run after it was refused',
  async (_label, mode, wakes) => {
    if (_label === 'project slug') {
      getRepoSlugCached.mockImplementation(refused)
    }
    const { view, settled } = render(mode, link(12))
    await settled()
    // The store rewrote the repo row: the effect re-runs for the same link.
    view.rerender({ query: link(12), row: repoRow() })
    await waitFor(() => expect(wakes()[1]).toBeDefined())
    expect(wakes()).toEqual([true, false])
  }
)

it('keeps a superseded link from marking the shown one settled', async () => {
  let answerFirst: () => void = () => {}
  lookupByOwnerRepo.mockImplementationOnce(
    () => new Promise((_resolve, reject) => (answerFirst = () => reject(new Error('late'))))
  )
  const { view, settled } = render('task-source', link(1))
  view.rerender({ query: link(12), row: repoRow() })
  await settled()
  answerFirst()
  // Let the superseded resolve's finally run before the re-run.
  await new Promise((resolve) => setTimeout(resolve, 0))
  view.rerender({ query: link(12), row: repoRow() })
  await waitFor(() => expect(lookupByOwnerRepo.mock.calls[2]).toBeDefined())
  expect(lookupByOwnerRepo.mock.calls.map(([args]) => [args.number, args.wakeWslDistro])).toEqual([
    [1, true],
    [12, true],
    [12, false]
  ])
})

it('wakes again when the same link is pasted after clearing the field', async () => {
  const { view, settled } = render('task-source', link(12))
  await settled()
  view.rerender({ query: '', row: repoRow(), idle: true })
  view.rerender({ query: link(12), row: repoRow() })
  await waitFor(() => expect(itemWakes()[1]).toBeDefined())
  expect(itemWakes()).toEqual([true, true])
})
