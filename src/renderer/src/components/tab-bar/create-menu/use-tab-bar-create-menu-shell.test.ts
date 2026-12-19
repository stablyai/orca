// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { useTabGroupCreationCommands } from '@/components/tab-group/workspace-model/useTabGroupCreationCommands'
import { activateOpenTabSearchResult } from '../create-entry/open-tab-selection-routing'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeUnifiedTab, makeTabGroup } from '@/store/slices/tabs/tab-group.test-fixture'
import { setFrameDrawnServerWorkspaces } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  captureTerminalCreateSelection,
  settleCreatedTerminal
} from '@/runtime/hosted-terminals/placement/web-runtime-terminal-placement-settlement'
import { restoreTerminalPaneLayout } from '@/components/terminal-pane/layout/terminal-pane-layout-restore'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import { singlePaneLayoutSnapshot } from '@/store/terminals/layout/terminal-single-pane-layout'
import { useTabBarCreateMenuShell } from './use-tab-bar-create-menu-shell'

vi.mock(import('@/lib/workspace/activation/worktree-activation'), async (original) => ({
  ...(await original()),
  activateAndRevealWorkspace: () => ({ primaryTabId: null })
}))

// Give xterm a focusable helper when its pane opens without requiring canvas in Happy DOM.
vi.mock(import('@/lib/pane-manager/pane-lifecycle'), async (original) => ({
  ...(await original()),
  openTerminal: (pane) => {
    const input = pane.container.appendChild(document.createElement('textarea'))
    input.className = 'xterm-helper-textarea'
    pane.terminal.focus = () => input.focus()
  }
}))

const initial = useAppStore.getState()
const worktreeId = 'repo1::/sample'

afterEach(() => {
  setFrameDrawnServerWorkspaces('server', new Set())
  useAppStore.setState(initial, true)
  cleanup()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('drops canceled New Tab focus without replaying it on the next close', () => {
  vi.useFakeTimers()
  const { result } = renderHook(useTabBarCreateMenuShell)
  const menu = result.current
  const newer = document.body.appendChild(document.createElement('input'))
  const target = document.body.appendChild(document.createElement('input'))
  const canceled = new Event('close', { cancelable: true })
  canceled.preventDefault()
  newer.focus()
  menu.queueFocusAfterNewTabMenuClose(() => target.focus(), true)
  menu.handleNewTabMenuCloseAutoFocus(canceled, false)
  expect(document.activeElement).toBe(newer)

  menu.queueFocusAfterNewTabMenuClose(() => target.focus())
  menu.handleNewTabMenuCloseAutoFocus(canceled, false)
  menu.handleNewTabMenuCloseAutoFocus(new Event('close'), true)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(newer)

  const ordinary = new Event('close', { cancelable: true })
  menu.queueFocusAfterNewTabMenuClose(() => target.focus())
  menu.handleNewTabMenuCloseAutoFocus(ordinary, false)
  vi.advanceTimersToNextFrame()
  expect(ordinary.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(target)
})

it('cancels the outstanding host retry on interrupted close', () => {
  vi.useFakeTimers()
  const { result } = renderHook(useTabBarCreateMenuShell)
  const menu = result.current
  menu.queueNewActiveTerminalFocusAfterNewTabMenuClose()
  menu.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
  vi.advanceTimersToNextFrame()
  expect(vi.getTimerCount()).toBe(1)
  const canceled = new Event('close', { cancelable: true })
  canceled.preventDefault()
  menu.handleNewTabMenuCloseAutoFocus(canceled, false)
  expect(vi.getTimerCount()).toBe(0)
})

function terminalTarget(id = 'new'): HTMLTextAreaElement {
  const tab = document.body.appendChild(document.createElement('div'))
  tab.dataset.terminalTabId = id
  const pane = tab.appendChild(document.createElement('div'))
  pane.dataset.leafId = useAppStore.getState().terminalLayoutsByTabId[id]?.activeLeafId ?? 'leaf'
  const target = pane.appendChild(document.createElement('textarea'))
  target.className = 'xterm-helper-textarea'
  return target
}

it.each(['cancel', 'unmount', 'claim', 'unclaimed'])(
  'checks ownership through the final terminal frame (%s)',
  (action) => {
    vi.useFakeTimers()
    const { result } = renderHook(useTabBarCreateMenuShell)
    const menu = result.current
    useAppStore.setState({ activeTabId: 'new', activeTabType: 'terminal' })
    const terminal = terminalTarget()
    menu.queueTerminalTabFocusAfterNewTabMenuClose('new')
    menu.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
    vi.advanceTimersToNextFrame()
    if (action === 'cancel') {
      const canceled = new Event('close', { cancelable: true })
      canceled.preventDefault()
      menu.handleNewTabMenuCloseAutoFocus(canceled, false)
    } else if (action === 'unmount') {
      menu.clearPendingNewTabMenuFocusOnUnmount(null)
    } else if (action === 'claim') {
      vi.advanceTimersToNextFrame()
      const input = document.body.appendChild(document.createElement('input'))
      input.focus()
      input.blur()
    }
    vi.runAllTimers()
    expect(document.activeElement).toBe(action === 'unclaimed' ? terminal : document.body)
  }
)

it('stops waiting for the host as soon as another field takes focus', () => {
  vi.useFakeTimers()
  const { result } = renderHook(useTabBarCreateMenuShell)
  const input = document.body.appendChild(document.createElement('input'))
  terminalTarget()
  result.current.queueNewActiveTerminalFocusAfterNewTabMenuClose()
  result.current.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
  vi.advanceTimersToNextFrame()
  input.focus()
  useAppStore.setState({ activeTabId: 'new', activeTabType: 'terminal' })
  vi.runAllTimers()
  expect(document.activeElement).toBe(input)
})

it.each(['before the menu frame', 'before delivery'])('yields to a newer selection %s', (when) => {
  vi.useFakeTimers()
  const menu = renderHook(useTabBarCreateMenuShell).result.current
  terminalTarget('a')
  const b = terminalTarget('b')
  useAppStore.setState({ activeTabType: 'terminal', activeTabId: 'a' })
  menu.queueTerminalTabFocusAfterNewTabMenuClose('a')
  menu.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
  if (when === 'before delivery') {
    vi.advanceTimersToNextFrame()
  }
  useAppStore.setState({ activeTabId: 'b' })
  if (when === 'before the menu frame') {
    focusTerminalTabSurface('b')
  }
  vi.runAllTimers()
  expect(document.activeElement).toBe(when === 'before delivery' ? document.body : b)
})

function setupMenu() {
  vi.useFakeTimers()
  const worktree = makeWorktree({ id: worktreeId, repoId: TEST_REPO.id, hostId: 'local' })
  useAppStore.setState({
    repos: [TEST_REPO],
    worktreesByRepo: { [TEST_REPO.id]: [worktree] },
    activeWorktreeId: worktreeId,
    activeRepoId: TEST_REPO.id,
    activeWorkspaceExecutionHostId: 'local',
    activeTabType: 'terminal',
    activeTabId: 'old',
    activeGroupIdByWorktree: { [worktreeId]: 'g' },
    groupsByWorktree: {
      [worktreeId]: [makeTabGroup({ id: 'g', worktreeId, activeTabId: 'old', tabOrder: ['old'] })]
    },
    unifiedTabsByWorktree: {
      [worktreeId]: [makeUnifiedTab({ id: 'old', worktreeId, groupId: 'g' })]
    }
  })
  const menu = renderHook(() => useTabBarCreateMenuShell(worktreeId)).result.current
  const cancel = () => {
    const input = document.body.appendChild(document.createElement('input'))
    input.focus()
    const close = new Event('close', { cancelable: true })
    close.preventDefault()
    menu.handleNewTabMenuCloseAutoFocus(close, false)
    return input
  }
  return { menu, cancel }
}

it('keeps local creation and terminal search under the menu’s cancellation', () => {
  const { menu, cancel } = setupMenu()
  const commands = renderHook(() =>
    useTabGroupCreationCommands({
      groupId: 'g',
      worktreeId,
      worktreeState: { mobileEmulatorEnabled: false }
    })
  ).result.current
  menu.queueNewActiveTerminalFocusAfterNewTabMenuClose()
  commands.newTerminalTab()
  const tab = useAppStore.getState().tabsByWorktree[worktreeId][0]
  expect(useAppStore.getState().activeTabId).toBe(tab.id)
  terminalTarget(tab.id)
  const input = cancel()
  vi.runAllTimers()
  expect(document.activeElement).toBe(input)

  const unified = useAppStore
    .getState()
    .unifiedTabsByWorktree[worktreeId].find((t) => t.entityId === tab.id)!
  const result = activateOpenTabSearchResult({
    source: 'workspace',
    contentType: 'terminal',
    id: 'result',
    title: 'Terminal',
    groupId: 'g',
    worktreeId,
    tabId: unified.id,
    entityId: tab.id,
    executionHostId: 'local',
    relativePath: null,
    occupantAgent: null,
    matchedText: null
  })
  if (result.status !== 'activated' || !result.focus) {
    throw new Error('Terminal search did not activate a result')
  }
  menu.queueFocusAfterNewTabMenuClose(result.focus)
  const next = cancel()
  vi.runAllTimers()
  expect(document.activeElement).toBe(next)
})

it.each([
  { targetGroupId: 'g', close: 'canceled' },
  { targetGroupId: undefined, close: 'canceled then blurred' },
  { targetGroupId: 'g', close: 'unclaimed' }
])(
  'preserves the menu handoff through a late hosted pane mount ($close)',
  async ({ targetGroupId, close }) => {
    vi.stubGlobal('api', { ui: {} })
    const { menu, cancel } = setupMenu()
    setFrameDrawnServerWorkspaces('server', new Set([worktreeId]))
    menu.queueNewActiveTerminalFocusAfterNewTabMenuClose()
    const selection = captureTerminalCreateSelection(worktreeId)
    const input = close === 'unclaimed' ? null : cancel()
    if (!input) {
      menu.handleNewTabMenuCloseAutoFocus(new Event('close'), false)
    } else if (close === 'canceled then blurred') {
      input.blur()
    }
    const id = 'web-terminal-new'
    const state = useAppStore.getState()
    useAppStore.setState({
      groupsByWorktree: {
        [worktreeId]: [{ ...state.groupsByWorktree[worktreeId][0], tabOrder: ['old', id] }]
      },
      unifiedTabsByWorktree: {
        [worktreeId]: [
          ...state.unifiedTabsByWorktree[worktreeId],
          makeUnifiedTab({ id, worktreeId, groupId: 'g' })
        ]
      }
    })
    const args = { worktreeId, targetGroupId, autoFocus: false }
    await settleCreatedTerminal('server', args, 'new', selection)
    expect(useAppStore.getState().activeTabId).toBe(id)
    vi.advanceTimersByTime(200)
    const root = document.body.appendChild(document.createElement('div'))
    root.dataset.terminalTabId = id
    const manager = new PaneManager(root, { linkOpenHint: () => '' })
    try {
      restoreTerminalPaneLayout({
        manager,
        ptyDeps: { mountFollowsTerminalPark: false },
        deps: {
          tabId: id,
          isActive: true,
          initialLayoutRef: { current: singlePaneLayoutSnapshot('leaf') },
          containerRef: { current: root },
          managerRef: { current: manager },
          expandedStyleSnapshotRef: { current: new Map() },
          paneTitlesRef: { current: {} },
          setPaneTitles: () => {},
          setExpandedPane: () => {}
        }
      })
      const owner = close === 'canceled' ? input : document.body
      expect(document.activeElement).toBe(owner)
      vi.runAllTimers()
      expect(document.activeElement).toBe(
        close === 'unclaimed' ? root.querySelector('textarea') : owner
      )
    } finally {
      manager.destroy()
    }
  }
)
