import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { selectEditorExternalWatchTargets } from './editor-external-watch-targets'

const STORE_ROOT = '/Users/u/Library/Containers'
const initial = useAppStore.getState()

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh)' }))
afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

function repo(id: string, overrides: Partial<Repo> = {}): Repo {
  return { id, path: '/src', displayName: id, badgeColor: '#000', addedAt: 0, ...overrides }
}

function searchIn(worktrees: Worktree[], repos: Repo[]): void {
  const worktreesByRepo: Record<string, Worktree[]> = {}
  for (const worktree of worktrees) {
    ;(worktreesByRepo[worktree.repoId] ??= []).push(worktree)
  }
  useAppStore.setState({
    repos,
    worktreesByRepo,
    activeWorktreeId: worktrees[0].id,
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    sshConnectionStates: new Map([
      ['c1', { targetId: 'c1', status: 'connected' as const, error: null, reconnectAttempt: 0 }]
    ])
  })
  useAppStore.getState().updateFileSearchState(worktrees[0].id, { active: true })
}

const watchedPaths = (): string[] =>
  selectEditorExternalWatchTargets(useAppStore.getState()).targets.map(
    (target) => target.worktreePath
  )

describe('Explorer watch targets during a Files search', () => {
  it('drops a local macOS store root, whether or not the local host is selected', () => {
    searchIn([makeWorktree({ id: 'R1::store', repoId: 'R1', path: STORE_ROOT })], [repo('R1')])
    expect(watchedPaths()).toEqual([])

    useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
    expect(watchedPaths()).toEqual([])
  })

  it('keeps an SSH or runtime-owned workspace at the same path', () => {
    searchIn(
      [makeWorktree({ id: 'R2::store', repoId: 'R2', path: STORE_ROOT })],
      [repo('R2', { connectionId: 'c1' })]
    )
    expect(watchedPaths()).toEqual([STORE_ROOT])

    searchIn(
      [
        makeWorktree({
          id: 'R3::store',
          repoId: 'R3',
          path: STORE_ROOT,
          hostId: 'runtime:env-1',
          runtimeOwnerEnvironmentId: 'env-1'
        })
      ],
      [repo('R3', { executionHostId: 'runtime:env-1' })]
    )
    expect(watchedPaths()).toEqual([STORE_ROOT])
  })

  it('rejects an ambiguous twin at host resolution and judges a qualified twin by its own host', () => {
    const setSearch = (active: boolean): void =>
      useAppStore.getState().updateFileSearchState('twin', { active })
    searchIn(
      [
        makeWorktree({ id: 'twin', repoId: 'R4', path: STORE_ROOT, hostId: 'local' }),
        makeWorktree({ id: 'twin', repoId: 'R5', path: STORE_ROOT, hostId: 'ssh:c1' })
      ],
      [repo('R4'), repo('R5', { connectionId: 'c1', executionHostId: 'ssh:c1' })]
    )
    // Unresolved: no row is chosen, so no watch exists whether or not a search is active.
    expect(watchedPaths()).toEqual([])
    setSearch(false)
    expect(watchedPaths()).toEqual([])

    useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
    expect(watchedPaths()).toEqual([STORE_ROOT])
    setSearch(true)
    expect(watchedPaths()).toEqual([])

    useAppStore.setState({ activeWorkspaceExecutionHostId: 'ssh:c1' })
    expect(watchedPaths()).toEqual([STORE_ROOT])
  })

  it('keeps a normal local workspace without rebuilding when the search toggles', () => {
    searchIn([makeWorktree({ id: 'R6::app', repoId: 'R6', path: '/work/app' })], [repo('R6')])
    const searching = selectEditorExternalWatchTargets(useAppStore.getState())
    expect(searching.targets.map((target) => target.worktreePath)).toEqual(['/work/app'])

    useAppStore.getState().updateFileSearchState('R6::app', { active: false })
    expect(selectEditorExternalWatchTargets(useAppStore.getState())).toBe(searching)
  })
})

it('keeps a placed editor’s root beyond the three recent workspaces only while its tab is present', () => {
  const home = 'folder:bot'
  const rows = ['project', 'old', 'one', 'two', 'three'].map((name) =>
    makeWorktree({ id: `R::/${name}`, repoId: 'R', path: `/${name}` })
  )
  useAppStore.setState({
    activeWorktreeId: home,
    rightSidebarOpen: false,
    repos: [repo('R')],
    worktreesByRepo: { R: rows },
    openFiles: rows.map(({ id, path }) => ({
      id: `${path}/file.ts`,
      filePath: `${path}/file.ts`,
      relativePath: 'file.ts',
      worktreeId: id,
      mode: 'edit',
      language: 'typescript',
      isDirty: false
    })),
    lastVisitedAtByWorktreeId: Object.fromEntries(rows.map(({ id }, index) => [id, index + 1]))
  })
  const tab = makeUnifiedTab({
    id: 'placed',
    entityId: '/project/file.ts',
    groupId: 'g',
    worktreeId: home,
    contentType: 'editor'
  })
  expect(watchedPaths().sort()).toEqual(['/one', '/three', '/two'])
  useAppStore.setState({ unifiedTabsByWorktree: { [home]: [tab, { ...tab, id: 'split' }] } })
  expect(watchedPaths().sort()).toEqual(['/one', '/project', '/three', '/two'])
  useAppStore.setState({ unifiedTabsByWorktree: { [home]: [] } })
  expect(watchedPaths().sort()).toEqual(['/one', '/three', '/two'])
})
