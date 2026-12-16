import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/attention/orca-window-foreground-focus', () => ({
  isOrcaWindowForegroundFocused: () => true
}))
vi.mock('./agent-auto-ack-presence', () => ({ isPresenceConfirmed: () => true }))

import {
  isTabOnScreen,
  isWorkspaceInSight,
  type AutoAckTargetState
} from './agent-auto-ack-targets'
import { resolveAgentAttention } from './agent-attention-policy'
import {
  CLOSED,
  gridViewStore,
  renderedGridCellsStore
} from '@/lib/workspace/grid-view/grid-view-core-store'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields the on-screen resolution reads.
  return value as T
}

// Two grid cells drawn side by side, each with one terminal tab showing.
function workbench(activeWorktreeId: string): AutoAckTargetState {
  const cell = (id: string) => ({
    groups: [{ id: `${id}-group`, activeTabId: `${id}-tab` }],
    tabs: [{ id: `${id}-tab`, contentType: 'terminal', entityId: `${id}-pty-tab` }]
  })
  return stub({
    activeView: 'terminal',
    activeWorktreeId,
    settings: null,
    floatingWorkspacePanelOpen: false,
    groupsByWorktree: { a: cell('a').groups, b: cell('b').groups },
    activeGroupIdByWorktree: { a: 'a-group', b: 'b-group' },
    unifiedTabsByWorktree: { a: cell('a').tabs, b: cell('b').tabs }
  })
}

/** An agent in `workspaceId`'s terminal finishes a turn: what the policy decides. */
function completionIn(state: AutoAckTargetState, workspaceId: string) {
  return resolveAgentAttention(
    {
      subject: { workspaceId, surfaceKey: `${workspaceId}-pty-tab:1` },
      reason: 'agent-completion',
      settlesTurn: true,
      hasFreshActivityEvidence: true
    },
    {
      hasLiveSession: () => true,
      admitSurface: () => ({ admitted: true, groupId: `${workspaceId}-pty-tab` }),
      isSurfaceViewed: () =>
        isTabOnScreen(state, workspaceId, `${workspaceId}-pty-tab`, 'terminal'),
      isWorkspaceViewed: () => false,
      isWorkspaceActive: (id) => isWorkspaceInSight(state, id),
      isWorkspaceMuted: () => false,
      resolveViewedSubjectKey: () => null
    }
  )
}

beforeEach(() => {
  gridViewStore.setState(
    {
      columns: [['a'], ['b']],
      focused: false,
      returnWorkspaceId: null,
      hostByWorkspaceId: {},
      laterByWorkspaceId: {}
    },
    true
  )
  renderedGridCellsStore.setState({ ids: ['a', 'b'] })
})

it('a completion in a shown but non-active cell stays unread, with no desktop notification', () => {
  const decision = completionIn(workbench('a'), 'b')
  expect(decision).toMatchObject({
    admitted: true,
    unread: { workspaceId: 'b', reason: 'agent-completion' },
    delivery: { workspaceIsActive: true }
  })
})

it('making the cell active puts its output on screen, so the scan reads it', () => {
  expect(isTabOnScreen(workbench('a'), 'b', 'b-pty-tab', 'terminal')).toBe(false)
  expect(isTabOnScreen(workbench('b'), 'b', 'b-pty-tab', 'terminal')).toBe(true)
})

it('a completion in the active cell is read where it happens', () => {
  const decision = completionIn(workbench('a'), 'a')
  expect(decision).toMatchObject({ admitted: true, unread: null })
})

it('in the active cell, a tab behind another stays unread until it is the one shown', () => {
  const state = workbench('b')
  // b's group gets a second tab, shown in front of the agent's tab.
  const tabs = [
    ...state.unifiedTabsByWorktree.b,
    stub<never>({ id: 'b-other', contentType: 'terminal', entityId: 'b-other-pty' })
  ]
  const behind = stub<AutoAckTargetState>({
    ...state,
    unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, b: tabs },
    groupsByWorktree: { ...state.groupsByWorktree, b: [{ id: 'b-group', activeTabId: 'b-other' }] }
  })
  expect(isTabOnScreen(behind, 'b', 'b-pty-tab', 'terminal')).toBe(false)
  expect(completionIn(behind, 'b')).toMatchObject({ unread: { workspaceId: 'b' } })
  expect(isTabOnScreen(state, 'b', 'b-pty-tab', 'terminal')).toBe(true)
})

// Shared-worker files keep module state: leave the grid closed for the next file.
afterEach(() => {
  gridViewStore.setState(CLOSED, true)
  renderedGridCellsStore.setState({ ids: null })
})
