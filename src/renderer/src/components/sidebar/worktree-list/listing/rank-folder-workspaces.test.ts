import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { WorkspaceSortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { getVisibleWorktreeShortcutTargets } from './visible-worktrees'

// Invariant: folder workspaces in a project group follow Sort by, and digit shortcuts count them in that order.

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function setAgent(folderId: string, state: 'working' | 'blocked', stateStartedAt: number): void {
  const worktreeId = `folder:${folderId}`
  useAppStore
    .getState()
    .setAgentStatus(
      `tab-${folderId}:1`,
      { state, prompt: 'Go', agentType: 'claude' },
      undefined,
      { updatedAt: NOW, stateStartedAt },
      { tabId: `tab-${folderId}`, worktreeId }
    )
}

it('orders folder workspaces by every Sort by mode', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const folder = (id: string, name: string, createdAt: number, lastActivityAt: number) => ({
    ...makeFolderWorkspace({ id, name, createdAt, lastActivityAt, sortOrder: createdAt }),
    manualOrder: undefined
  })
  const agentTab = (id: string) => ({
    [`folder:${id}`]: [
      makeTab({ id: `tab-${id}`, worktreeId: `folder:${id}`, ptyId: `pty-${id}`, title: 'Shell' })
    ]
  })
  useAppStore.setState({
    projectGroups: [
      {
        id: 'group-1',
        name: 'Group',
        parentPath: '/work',
        parentGroupId: null,
        createdFrom: 'folder-scan',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0
      }
    ],
    folderWorkspaces: [
      folder('new', 'c new', NOW - 2 * HOUR, 0),
      folder('blocked', 'a blocked', NOW - 9 * HOUR, NOW - 8 * HOUR),
      folder('working', 'd working', NOW - 7 * HOUR, NOW - 6 * HOUR),
      { ...folder('recent', 'b recent', NOW - 9 * HOUR, NOW - HOUR), manualOrder: 1 }
    ],
    tabsByWorktree: { ...agentTab('blocked'), ...agentTab('working') },
    ptyIdsByTabId: { 'tab-blocked': ['pty-blocked'], 'tab-working': ['pty-working'] },
    groupBy: 'repo',
    showSleepingWorkspaces: true
  })
  // Turns as old as the rows' own activity, so Recent and Agent activity differ.
  setAgent('blocked', 'blocked', NOW - 8 * HOUR)
  setAgent('working', 'working', NOW - 6 * HOUR)

  const orderFor = (sortBy: WorkspaceSortBy): string[] => {
    useAppStore.setState({ sortBy })
    return getVisibleWorktreeShortcutTargets().map(({ id }) => id.slice('folder:'.length))
  }

  expect(orderFor('name')).toEqual(['blocked', 'recent', 'new', 'working'])
  expect(orderFor('repo')).toEqual(['blocked', 'recent', 'new', 'working'])
  expect(orderFor('recent')).toEqual(['recent', 'new', 'working', 'blocked'])
  expect(orderFor('smart')).toEqual(['blocked', 'working', 'recent', 'new'])
  expect(orderFor('manual')).toEqual(['new', 'working', 'blocked', 'recent'])
})
