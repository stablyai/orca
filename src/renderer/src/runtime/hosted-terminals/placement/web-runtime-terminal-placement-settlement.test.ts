import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resetWebSessionFocusIntentForTests } from '../../web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  activateFrameDrawnCreatedTerminal,
  captureTerminalCreateSelection
} from './web-runtime-terminal-placement-settlement'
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

it('activates the second tab on rapid double create in a frame-drawn workspace', async () => {
  setFrameDrawnServerWorkspaces(environmentId, new Set([worktreeId]))
  const first = webTerminalMirroredTabId('first')
  const second = webTerminalMirroredTabId('second')
  const tab = (id: string) =>
    makeUnifiedTab({ id, groupId: 'left', worktreeId, contentType: 'terminal' })
  const baseTabs = [tab(old)]
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    groupsByWorktree: {
      [worktreeId]: [{ id: 'left', worktreeId, activeTabId: old, tabOrder: [old] }]
    },
    unifiedTabsByWorktree: { [worktreeId]: baseTabs }
  })
  useAppStore.getState().focusGroup(worktreeId, 'left')
  let count = 0
  const call = async () => ({
    ok: true,
    result: { tab: { id: ++count === 1 ? 'first' : 'second' } }
  })
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })

  const p1 = createWebRuntimeSessionTerminalResult({
    environmentId,
    worktreeId,
    selectWorktree: false,
    activate: true,
    targetGroupId: 'left'
  })
  const p2 = createWebRuntimeSessionTerminalResult({
    environmentId,
    worktreeId,
    selectWorktree: false,
    activate: true,
    targetGroupId: 'left'
  })
  // Layout frames draw both tabs before settlement resolves.
  useAppStore.setState((state) => ({
    unifiedTabsByWorktree: { [worktreeId]: [...baseTabs, tab(first), tab(second)] },
    groupsByWorktree: {
      [worktreeId]: state.groupsByWorktree[worktreeId].map((group) => ({
        ...group,
        tabOrder: [...group.tabOrder, first, second]
      }))
    }
  }))

  await Promise.all([p1, p2])
  const state = useAppStore.getState()
  expect(state.groupsByWorktree[worktreeId][0].activeTabId).toBe(second)
  expect(state.activeTabId).toBe(second)
  expect(state.activeTabType).toBe('terminal')
})

it('updates activeTabType and activeTabId when creating without targetGroupId from a browser tab', async () => {
  setFrameDrawnServerWorkspaces(environmentId, new Set([worktreeId]))
  const page = makeUnifiedTab({ id: 'page', groupId: 'left', worktreeId, contentType: 'browser' })
  const terminal = makeUnifiedTab({
    id: created,
    groupId: 'left',
    worktreeId,
    contentType: 'terminal'
  })
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    groupsByWorktree: {
      [worktreeId]: [{ id: 'left', worktreeId, activeTabId: 'page', tabOrder: ['page'] }]
    },
    unifiedTabsByWorktree: { [worktreeId]: [page] }
  })
  useAppStore.getState().focusGroup(worktreeId, 'left')
  expect(useAppStore.getState().activeTabType).toBe('browser')
  const call = async () => ({ ok: true, result: { tab: { id: 'new' } } })
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })

  const pending = createWebRuntimeSessionTerminalResult({
    environmentId,
    worktreeId,
    selectWorktree: false,
    activate: true
  })
  useAppStore.setState((state) => ({
    unifiedTabsByWorktree: { [worktreeId]: [page, terminal] },
    groupsByWorktree: {
      [worktreeId]: state.groupsByWorktree[worktreeId].map((group) => ({
        ...group,
        tabOrder: [...group.tabOrder, created]
      }))
    }
  }))

  expect((await pending).outcome.status).toBe('created')
  const state = useAppStore.getState()
  expect(state.groupsByWorktree[worktreeId][0].activeTabId).toBe(created)
  expect(state.activeTabType).toBe('terminal')
  expect(state.activeTabTypeByWorktree[worktreeId]).toBe('terminal')
  expect(state.activeTabId).toBe(created)
})

it('selects the second tab when two empty-group creates settle out of order', async () => {
  const firstId = webTerminalMirroredTabId('term-1')
  const secondId = webTerminalMirroredTabId('term-2')
  setFrameDrawnServerWorkspaces(environmentId, new Set([worktreeId]))
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeGroupIdByWorktree: { [worktreeId]: 'left' },
    groupsByWorktree: {
      [worktreeId]: [{ id: 'left', worktreeId, activeTabId: null, tabOrder: [] }]
    },
    unifiedTabsByWorktree: { [worktreeId]: [] }
  })

  const firstSelection = captureTerminalCreateSelection(worktreeId)
  const secondSelection = captureTerminalCreateSelection(worktreeId)

  // Layout auto-selects the first tab before either create settles, and the second settles first.
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({ id: firstId, groupId: 'left', worktreeId, contentType: 'terminal' }),
        makeUnifiedTab({ id: secondId, groupId: 'left', worktreeId, contentType: 'terminal' })
      ]
    },
    groupsByWorktree: {
      [worktreeId]: [
        { id: 'left', worktreeId, activeTabId: firstId, tabOrder: [firstId, secondId] }
      ]
    }
  })

  const secondSettling = activateFrameDrawnCreatedTerminal(
    environmentId,
    worktreeId,
    'term-2',
    secondSelection
  )
  // Let second settle past waitForMirroredTerminalTab into the batch wait before first reports its ID.
  await Promise.resolve()
  await Promise.resolve()
  const firstSettling = activateFrameDrawnCreatedTerminal(
    environmentId,
    worktreeId,
    'term-1',
    firstSelection
  )
  await Promise.all([secondSettling, firstSettling])
  expect(useAppStore.getState().groupsByWorktree[worktreeId][0].activeTabId).toBe(secondId)
})

it('preserves explicit user navigation to an earlier batch terminal before settlement', async () => {
  const firstId = webTerminalMirroredTabId('term-1')
  const secondId = webTerminalMirroredTabId('term-2')
  setFrameDrawnServerWorkspaces(environmentId, new Set([worktreeId]))
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeGroupIdByWorktree: { [worktreeId]: 'left' },
    groupsByWorktree: {
      [worktreeId]: [{ id: 'left', worktreeId, activeTabId: null, tabOrder: [] }]
    },
    unifiedTabsByWorktree: { [worktreeId]: [] }
  })

  const firstSelection = captureTerminalCreateSelection(worktreeId)
  const secondSelection = captureTerminalCreateSelection(worktreeId)

  // Layout initially auto-selects tab-2, then the user explicitly switches to tab-1 before settlement.
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({ id: firstId, groupId: 'left', worktreeId, contentType: 'terminal' }),
        makeUnifiedTab({ id: secondId, groupId: 'left', worktreeId, contentType: 'terminal' })
      ]
    },
    groupsByWorktree: {
      [worktreeId]: [
        { id: 'left', worktreeId, activeTabId: secondId, tabOrder: [firstId, secondId] }
      ]
    }
  })
  useAppStore.setState({
    groupsByWorktree: {
      [worktreeId]: [
        { id: 'left', worktreeId, activeTabId: firstId, tabOrder: [firstId, secondId] }
      ]
    }
  })

  await Promise.all([
    activateFrameDrawnCreatedTerminal(environmentId, worktreeId, 'term-2', secondSelection),
    activateFrameDrawnCreatedTerminal(environmentId, worktreeId, 'term-1', firstSelection)
  ])
  expect(useAppStore.getState().groupsByWorktree[worktreeId][0].activeTabId).toBe(firstId)
})
