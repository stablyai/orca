// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { seedSidebarHostCatalogs } from '@/store/repos/saved-sidebar-host-catalog'
import { group, prEntry, repo, wt } from '../parity/sidebar-list-golden-factories.test-fixture'
import { computeRenderedSidebarRows } from './rendered-sidebar-worktree-order'

it('resolves each pinned and ordinary worktree to its own host registration and review', () => {
  const initial = useAppStore.getInitialState()
  const local = repo('twin', 'Live twin', {
    path: '/local/twin',
    executionHostId: 'local',
    projectGroupId: 'team'
  })
  const linux = repo('twin', 'Saved twin', { path: '/linux/twin', projectGroupId: 'team' })
  const worktrees = [
    wt(local, 'local-checkout', { branch: 'refs/heads/feature' }),
    wt(linux, 'linux-checkout', {
      branch: 'refs/heads/feature',
      hostId: 'runtime:linux',
      isPinned: true
    })
  ]
  const state = {
    ...initial,
    repos: [local],
    savedSidebarHostCatalogs: seedSidebarHostCatalogs(initial, {
      linux: { repos: [linux], sidebarOnly: true }
    }),
    projectGroups: [group('team', 'Team')],
    settings: { ...getDefaultSettings('/home/user'), showPinnedWorktreesInGroups: true },
    worktreesByRepo: { twin: worktrees },
    workspaceHostScope: 'all' as const,
    visibleWorkspaceHostIds: null,
    sortBy: 'manual' as const,
    prCache: {
      'twin::feature': prEntry(1, 'open'),
      'runtime:linux::twin::feature': prEntry(2, 'merged')
    }
  }
  const rows = computeRenderedSidebarRows({ ...state, groupBy: 'repo' }, new Map(), worktrees)
  expect(rows.flatMap((row) => (row.type === 'header' && row.label ? [row.label] : []))).toEqual([
    'Team',
    'Live twin'
  ])
  const items = rows.filter((row) => row.type === 'item')
  expect(
    items.map(({ worktree, occurrence, repo }) => [
      worktree.displayName,
      occurrence?.placement,
      repo?.path,
      repo?.executionHostId
    ])
  ).toEqual([
    ['linux-checkout', 'pinned', '/linux/twin', 'runtime:linux'],
    ['local-checkout', 'natural', '/local/twin', 'local'],
    ['linux-checkout', 'natural', '/linux/twin', 'runtime:linux']
  ])
  const reviewRows = computeRenderedSidebarRows(
    { ...state, groupBy: 'pr-status' },
    new Map(),
    worktrees
  )
  expect(
    reviewRows
      .filter((row) => row.type === 'item')
      .map((row) => [row.worktree.displayName, row.sectionKey])
  ).toEqual([
    ['linux-checkout', 'pinned'],
    ['linux-checkout', 'pr:done'],
    ['local-checkout', 'pr:in-review']
  ])
})
