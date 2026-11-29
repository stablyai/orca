import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'

const mocks = vi.hoisted(() => ({
  state: {
    sidebarProjectsFirst: false,
    collapsedGroups: new Set<string>(),
    revealWorktreeInSidebar: vi.fn()
  },
  activateWorktreeFromSidebar: vi.fn(),
  requestScrollToCurrentWorkspaceReveal: vi.fn()
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/workspace/activation/sidebar-worktree-activation', () => ({
  activateWorktreeFromSidebar: mocks.activateWorktreeFromSidebar
}))
vi.mock('@/lib/workspace/navigation/scroll-to-current-workspace-status', () => ({
  requestScrollToCurrentWorkspaceReveal: mocks.requestScrollToCurrentWorkspaceReveal
}))

import {
  clearBotsKeyboardCycleEntries,
  publishBotsKeyboardCycleEntries,
  type BotsKeyboardCycleEntry
} from './bots-keyboard-cycle-entries'
import { stepSidebarWorkspace } from './sidebar-shortcut-step'

function makeWorktree(id: string): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: `/repo/${id}`,
    head: 'abc123',
    branch: id,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
}

function projectRow(id: string): HostSectionRow {
  return {
    type: 'item',
    rowKey: `row:${id}`,
    sectionKey: 'repo-1',
    worktree: makeWorktree(id),
    repo: undefined,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 0
  }
}

function botEntry(homeId: string, opens: boolean): BotsKeyboardCycleEntry {
  return {
    worktreeId: `folder:${homeId}`,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    open: vi.fn(() => opens)
  }
}

const owner = Symbol('test-bots-section')

function stepFrom(active: string, direction: 'up' | 'down' = 'down') {
  return stepSidebarWorkspace({
    withBots: true,
    rows: [projectRow('p1'), projectRow('p2')],
    pinnedDisplayPolicy: 'single-location',
    activeWorktreeId: active,
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    lastActiveWorkspace: null,
    navHistory: [],
    navHistoryIndex: -1,
    direction
  })
}

beforeEach(() => {
  mocks.state.sidebarProjectsFirst = false
  mocks.state.collapsedGroups = new Set()
  vi.clearAllMocks()
})

afterEach(() => {
  clearBotsKeyboardCycleEntries(owner)
})

describe('stepSidebarWorkspace', () => {
  it('opens nothing until the step is activated, so a held key only previews a bot', () => {
    const botA = botEntry('bot-a', true)
    publishBotsKeyboardCycleEntries(owner, [botA])
    const target = stepFrom('p2')
    expect(target?.worktreeId).toBe('folder:bot-a')
    expect(botA.open).not.toHaveBeenCalled()
    target?.activate()
    expect(botA.open).toHaveBeenCalledTimes(1)
    expect(mocks.requestScrollToCurrentWorkspaceReveal).toHaveBeenCalledWith({ highlight: false })
  })

  it('moves past a bot whose home cannot open to the next bot', () => {
    const botA = botEntry('bot-a', false)
    const botB = botEntry('bot-b', true)
    publishBotsKeyboardCycleEntries(owner, [botA, botB])
    stepFrom('p2')?.activate()
    expect(botA.open).toHaveBeenCalledTimes(1)
    expect(botB.open).toHaveBeenCalledTimes(1)
  })

  it('moves past a bot that cannot open to the next Projects row, revealing it', () => {
    const botA = botEntry('bot-a', false)
    publishBotsKeyboardCycleEntries(owner, [botA])
    stepFrom('p2')?.activate()
    expect(mocks.activateWorktreeFromSidebar).toHaveBeenCalledWith('p1', LOCAL_EXECUTION_HOST_ID, {
      revealInSidebar: false
    })
    expect(mocks.state.revealWorktreeInSidebar).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ rowKey: 'row:p1' })
    )
  })

  it('stops once every bot has failed and Projects is folded', () => {
    const botA = botEntry('bot-a', false)
    const botB = botEntry('bot-b', false)
    publishBotsKeyboardCycleEntries(owner, [botA, botB])
    mocks.state.collapsedGroups = new Set([PROJECTS_SECTION_GROUP_KEY])
    stepFrom('folder:bot-b')?.activate()
    expect(botA.open).toHaveBeenCalledTimes(1)
    expect(botB.open).toHaveBeenCalledTimes(1)
    expect(mocks.activateWorktreeFromSidebar).not.toHaveBeenCalled()
  })

  it('skips folded Projects while Bots shows with no row, and ignores a kept fold with Bots off', () => {
    mocks.state.collapsedGroups = new Set([PROJECTS_SECTION_GROUP_KEY])
    publishBotsKeyboardCycleEntries(owner, [])
    expect(stepFrom('p1')).toBeNull()
    clearBotsKeyboardCycleEntries(owner)
    expect(stepFrom('p1')?.worktreeId).toBe('p2')
  })
})
