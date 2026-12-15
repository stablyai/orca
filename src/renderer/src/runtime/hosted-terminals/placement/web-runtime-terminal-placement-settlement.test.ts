import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resetWebSessionFocusIntentForTests } from '../../web-session-tabs-sync/navigation/web-session-focus-intent'
import { createWebRuntimeSessionTerminalResult } from '../creation/web-runtime-terminal-create-operation'
import { webTerminalMirroredTabId } from './web-session-terminal-placement'

vi.mock('../../web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: async () => {}
}))

const worktreeId = 'repo::/worktree'
const environmentId = 'server'
const old = webTerminalMirroredTabId('old')
const created = webTerminalMirroredTabId('new')

afterEach(() => {
  setFrameDrawnServerWorkspaces(environmentId, new Set())
  resetWebSessionFocusIntentForTests()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it.each([
  ['terminal', old, 'left', created],
  ['browser', 'page', 'left', created],
  ['anchor only', old, 'left', created],
  ['background', 'page', 'left', 'page'],
  ['switch tab', old, 'left', 'page'],
  ['switch tab', old, 'right', 'page'],
  ['switch group', old, 'left', 'other'],
  ['switch group', old, 'right', 'other']
])(
  'respects caller selection on %s from %s with a frame in %s',
  async (mode, initial, landed, expected) => {
    setFrameDrawnServerWorkspaces(environmentId, new Set([worktreeId]))
    const tab = (id: string, groupId: string) =>
      makeUnifiedTab({
        id,
        groupId,
        worktreeId,
        contentType: id === 'page' ? 'browser' : 'terminal'
      })
    const tabs = [tab(old, 'left'), tab('page', 'left'), tab('other', 'right')]
    const groups = [
      { id: 'left', worktreeId, activeTabId: initial, tabOrder: [old, 'page'] },
      { id: 'right', worktreeId, activeTabId: 'other', tabOrder: ['other'] }
    ]
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      groupsByWorktree: { [worktreeId]: groups },
      unifiedTabsByWorktree: { [worktreeId]: tabs }
    })
    useAppStore.getState().focusGroup(worktreeId, 'left')
    expect(useAppStore.getState().activeTabType).toBe(initial === 'page' ? 'browser' : 'terminal')
    const call = async () => ({ ok: true, result: { tab: { id: 'new' } } })
    vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
    const pending = createWebRuntimeSessionTerminalResult({
      environmentId,
      worktreeId,
      selectWorktree: false,
      activate: mode !== 'background',
      ...(mode === 'anchor only' ? { afterTabId: old } : { targetGroupId: 'left' })
    })
    if (mode === 'switch tab') {
      useAppStore.getState().activateTab('page', { worktreeId })
      useAppStore.getState().focusGroup(worktreeId, 'left')
    }
    if (mode === 'switch group') {
      useAppStore.getState().focusGroup(worktreeId, 'right')
    }
    // The layout frame adds the tab without changing the viewer's selection.
    useAppStore.setState((state) => ({
      unifiedTabsByWorktree: { [worktreeId]: [...tabs, tab(created, landed)] },
      groupsByWorktree: {
        [worktreeId]: state.groupsByWorktree[worktreeId].map((group) =>
          group.id === landed ? { ...group, tabOrder: [...group.tabOrder, created] } : group
        )
      }
    }))
    expect((await pending).outcome.status).toBe('created')
    const state = useAppStore.getState()
    const [left, right] = state.groupsByWorktree[worktreeId]
    expect(left.tabOrder).toContain(created)
    expect(state.activeGroupIdByWorktree[worktreeId]).toBe(expected === 'other' ? 'right' : 'left')
    expect((expected === 'other' ? right : left).activeTabId).toBe(expected)
    expect(state.activeTabType).toBe(expected === 'page' ? 'browser' : 'terminal')
    expect(state.activeTabTypeByWorktree[worktreeId]).toBe(state.activeTabType)
    if (expected !== 'page') {
      expect(state.activeTabId).toBe(expected)
    }
  }
)

it.each([
  ['stays on bot home', false, created],
  ['switches tab mid-create', true, 'page']
])(
  'activates when a workspace becomes frame-drawn mid-create (%s)',
  async (_label, switchesAway, expected) => {
    const botHome = 'structured-agent-session-bot-home'
    const tab = (id: string, groupId: string) =>
      makeUnifiedTab({
        id,
        groupId,
        worktreeId,
        contentType: id === botHome ? 'agent-session' : id === 'page' ? 'browser' : 'terminal'
      })
    const tabs = [tab(botHome, 'left'), tab('page', 'left')]
    const groups = [{ id: 'left', worktreeId, activeTabId: botHome, tabOrder: [botHome, 'page'] }]
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      groupsByWorktree: { [worktreeId]: groups },
      unifiedTabsByWorktree: { [worktreeId]: tabs }
    })
    useAppStore.getState().focusGroup(worktreeId, 'left')
    expect(useAppStore.getState().activeTabType).toBe('agent-session')

    // Start non-frame-drawn, then transition to frame-drawn before the create settles.
    const call = async () => ({ ok: true, result: { tab: { id: 'new' } } })
    vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
    const pending = createWebRuntimeSessionTerminalResult({
      environmentId,
      worktreeId,
      selectWorktree: false,
      activate: true,
      targetGroupId: 'left'
    })
    if (switchesAway) {
      useAppStore.getState().activateTab('page', { worktreeId })
      useAppStore.getState().focusGroup(worktreeId, 'left')
    }
    setFrameDrawnServerWorkspaces(environmentId, new Set([worktreeId]))
    useAppStore.setState((state) => ({
      unifiedTabsByWorktree: { [worktreeId]: [...tabs, tab(created, 'left')] },
      groupsByWorktree: {
        [worktreeId]: state.groupsByWorktree[worktreeId].map((group) =>
          group.id === 'left' ? { ...group, tabOrder: [...group.tabOrder, created] } : group
        )
      }
    }))
    expect((await pending).outcome.status).toBe('created')
    const state = useAppStore.getState()
    expect(state.groupsByWorktree[worktreeId][0]?.activeTabId).toBe(expected)
    expect(state.activeTabType).toBe(expected === 'page' ? 'browser' : 'terminal')
    expect(state.activeTabTypeByWorktree[worktreeId]).toBe(state.activeTabType)
    if (expected === created) {
      expect(state.activeTabId).toBe(created)
      expect(state.activeTabIdByWorktree[worktreeId]).toBe(created)
    }
  }
)
