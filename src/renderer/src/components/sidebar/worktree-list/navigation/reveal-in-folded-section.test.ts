// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WorktreeItemRow } from '../listing/renderable-rows'
import type { PendingSidebarRevealArgs } from './pending-reveal-inputs'
import { usePendingSidebarReveal } from './use-pending-reveal'

const initial = useAppStore.getState()
const worktree = makeWorktree({ id: 'recipes::/recipes/soups', repoId: 'recipes' })

let toggles = 0
const scroller = document.createElement('div')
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
    scrollRef: { current: scroller },
    worktrees: [worktree],
    folderWorkspaces: [],
    repoMap: new Map(),
    worktreeMap: new Map([[worktree.id, worktree]]),
    worktreeLineageById: {},
    collapsedGroups: useAppStoreKey('collapsedGroups'),
    toggleGroup: (key) => {
      toggles += 1
      if (toggles > 5) {
        throw new Error('The fold is written in a loop')
      }
      toggleCollapsedGroup(key)
    },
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
  toggles = 0
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

it.each([
  {
    how: 'opening a workspace',
    options: {},
    bots: true,
    folded: ['projects-section'],
    moves: false
  },
  {
    how: 'an agent opening a terminal',
    options: { keepFolds: true },
    bots: true,
    folded: ['projects-section'],
    moves: false
  },
  {
    how: 'asking to see it',
    options: { unfoldSection: true },
    bots: true,
    folded: [],
    moves: true
  },
  {
    how: 'opening it in a list that stands alone',
    options: {},
    bots: false,
    folded: ['projects-section'],
    moves: true
  },
  {
    how: 'asking to see it with Projects switched off',
    options: { unfoldSection: true },
    bots: true,
    projects: false,
    folded: ['projects-section'],
    moves: false
  }
])('leaves folded $folded after $how', ({ options, bots, projects = true, folded, moves }) => {
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  const settings = {
    ...getDefaultSettings('/home/maya'),
    showBotsSection: bots,
    showProjectsSection: projects
  }
  useAppStore.setState({ settings, collapsedGroups: new Set(['projects-section']) })
  const dropped = vi.fn()
  scroller.addEventListener(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT, dropped, { once: true })
  useAppStore.getState().revealWorktreeInSidebar(worktree.id, options)
  renderHook(useFoldedProjectsList)
  expect([...useAppStore.getState().collapsedGroups]).toEqual(folded)
  expect(useAppStore.getState().pendingRevealWorktree === null).toBe(!moves)
  expect(dropped.mock.calls.length > 0).toBe(moves)
  scroller.removeEventListener(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT, dropped)
})
