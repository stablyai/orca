// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { WorktreeItemRow } from '../listing/renderable-rows'
import type { PendingSidebarRevealArgs } from './pending-reveal-inputs'
import { usePendingSidebarReveal } from './use-pending-reveal'

const initial = useAppStore.getState()
const worktree = makeWorktree({ id: 'recipes::/recipes/soups', repoId: 'recipes' })

const row: WorktreeItemRow = {
  type: 'item',
  rowKey: worktree.id,
  sectionKey: 'repo:recipes',
  worktree,
  repo: undefined,
  depth: 0,
  groupDepth: 0,
  isLastLineageChild: false,
  lineageChildCount: 0
}

function useFoldedProjectsList(): void {
  const { clearPendingRevealWorktreeId, clearPendingRevealSidebarRow, toggleCollapsedGroup } =
    useAppStore.getState()
  const args: PendingSidebarRevealArgs = {
    occurrencePlan: {
      bySection: new Map(),
      preferredByIdentity: new Map(),
      hostIdOf: () => 'local'
    },
    pendingRevealWorktree: useAppStoreKey('pendingRevealWorktree'),
    pendingRevealSidebarRow: null,
    clearPendingRevealWorktreeId,
    clearPendingRevealSidebarRow,
    agentSendTargetWorktreeId: null,
    renderRows: [row],
    virtualizer: null,
    scrollRef: { current: null },
    worktrees: [worktree],
    folderWorkspaces: [],
    repoMap: new Map(),
    worktreeMap: new Map([[worktree.id, worktree]]),
    worktreeLineageById: {},
    collapsedGroups: useAppStoreKey('collapsedGroups'),
    toggleGroup: toggleCollapsedGroup,
    groupBy: 'repo',
    pinnedDisplayPolicy: 'single-location',
    defaultHostId: 'local',
    prCache: null,
    workspaceStatuses: [],
    settings: null,
    projectGroups: [],
    flashRevealedRow: () => {},
    markRevealScroll: () => {},
    schedulePendingRevealFrame: (callback) => callback(0),
    cancelPendingRevealFrames: () => {}
  }
  usePendingSidebarReveal({ ...args, selectedWorktreeIds: new Set() })
}

afterEach(() => {
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

it.each([
  { how: 'opening a workspace', options: {}, folded: ['projects-section'] },
  { how: 'asking to see it', options: { unfoldSection: true }, folded: [] }
])('leaves folded $folded after $how', ({ options, folded }) => {
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  useAppStore.setState({ collapsedGroups: new Set(['projects-section']) })
  useAppStore.getState().revealWorktreeInSidebar(worktree.id, options)
  renderHook(useFoldedProjectsList)
  expect([...useAppStore.getState().collapsedGroups]).toEqual(folded)
})
