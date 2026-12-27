import { expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { buildWorkspaceSessionKeyedWrite } from './workspace-session-keyed-write'
import { buildWorkspaceSessionPatch } from './workspace-session-patch'
import { createUnifiedTabSessionCache } from './workspace-session-unified-tabs'
import { UNIFIED_TITLE_SCOPE } from './workspace-session-title-partitions'

const UNIFIED_FIELDS = [
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'activeGroupIdByWorktree'
] as const

it('a title change beside a Host tab stays keyed and writes what the whole rebuild writes', () => {
  const store = createTestStore()
  const worktree = makeWorktree({ id: `${TEST_REPO.id}::/wt`, repoId: TEST_REPO.id, path: '/wt' })
  seedStore(store, {
    worktreesByRepo: { [TEST_REPO.id]: [worktree] },
    activeWorktreeId: worktree.id
  })
  store.setState({
    openFiles: [
      makeOpenFile({ id: '/wt/a.ts', worktreeId: worktree.id }),
      makeOpenFile({
        id: '/home/u/.bashrc',
        worktreeId: worktree.id,
        readOnly: true,
        hostBrowse: true
      })
    ]
  })
  const { createUnifiedTab } = store.getState()
  createUnifiedTab(worktree.id, 'terminal', { id: 'term', entityId: 'term', label: 'Terminal' })
  createUnifiedTab(worktree.id, 'editor', { id: 'ed', entityId: '/wt/a.ts', label: 'a.ts' })
  createUnifiedTab(worktree.id, 'editor', {
    id: 'host',
    entityId: '/home/u/.bashrc',
    label: '.bashrc'
  })
  expect(store.getState().groupsByWorktree[worktree.id]?.[0]?.tabOrder).toContain('host')

  const cache = createUnifiedTabSessionCache()
  buildWorkspaceSessionPatch(store.getState(), UNIFIED_FIELDS, cache)
  store.setState((state) => ({
    unifiedTabsByWorktree: {
      [worktree.id]: state.unifiedTabsByWorktree[worktree.id]!.map((tab) =>
        tab.id === 'term' ? { ...tab, label: 'Claude Code — Renamed' } : tab
      )
    }
  }))
  const state = store.getState()

  const keyed = buildWorkspaceSessionKeyedWrite(
    state,
    new Map([[UNIFIED_TITLE_SCOPE, new Set([worktree.id])]]),
    cache
  )
  const whole = buildWorkspaceSessionPatch(state, UNIFIED_FIELDS, createUnifiedTabSessionCache())

  expect(keyed, 'the title write stays on the keyed path').not.toBeNull()
  expect(keyed?.entries?.unifiedTabs?.[worktree.id]).toEqual(whole.unifiedTabs?.[worktree.id])
  expect(keyed?.entries?.tabGroups?.[worktree.id]).toEqual(whole.tabGroups?.[worktree.id])
  expect(keyed?.entries?.tabGroupLayouts?.[worktree.id]).toEqual(
    whole.tabGroupLayouts?.[worktree.id]
  )
  expect(keyed?.entries?.activeGroupIdByWorktree?.[worktree.id]).toBe(
    whole.activeGroupIdByWorktree?.[worktree.id]
  )
  // Equal to the keyed write above, and typed: the written tabs and groups hold no Host chrome.
  expect(whole.unifiedTabs?.[worktree.id]?.map((tab) => tab.id)).toEqual(['term', 'ed'])
  expect(whole.unifiedTabs?.[worktree.id]?.[0]?.label).toBe('Claude Code — Renamed')
  expect(whole.tabGroups?.[worktree.id]).toHaveLength(1)
  for (const group of whole.tabGroups?.[worktree.id] ?? []) {
    expect(group.tabOrder).not.toContain('host')
    expect(group.activeTabId).not.toBe('host')
  }
})
