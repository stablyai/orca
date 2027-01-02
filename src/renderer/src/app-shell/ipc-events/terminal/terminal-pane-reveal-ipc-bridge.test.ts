import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { isTerminalLeafId } from '#shared/workspace-layout/stable-pane-id'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import type { TerminalPaneRevealRequest } from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import { handleFocusTerminalPaneDetail } from '@/components/terminal-pane/input/focus/focus-terminal-pane-event'
import type { FocusTerminalPaneDetail } from '@/constants/terminal'
import { beginWebRuntimeSplitFocusRequest } from '@/runtime/hosted-terminals/actions/web-runtime-split-focus'
import { captureTerminalCreateSelection } from '@/runtime/hosted-terminals/placement/web-runtime-terminal-create-selection'
import { setFrameDrawnServerWorkspaces } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  peekWebSessionFocusIntent,
  resetWebSessionFocusIntentForTests
} from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { useAppStore } from '@/store/index'
import { showFramePatch } from '@/store/slices/tabs/moved-tab-selection'
import type { AppState } from '@/store/types'
import { registerTerminalPaneRevealIpcBridge } from './terminal-pane-reveal-ipc-bridge'

const activateAndRevealWorkspaceMock = vi.fn((..._args: unknown[]) => ({ primaryTabId: null }))

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: (...args: unknown[]) => activateAndRevealWorkspaceMock(...args)
}))

vi.mock('@/lib/pane-manager/pane-focus/focused-pane-rim-flash', () => ({
  flashChatPaneRim: () => {},
  flashFocusedPaneRim: () => {}
}))

const ENV = 'env-1'
const WT = 'repo::/srv/app'
const SHOWN = toWebTerminalSurfaceTabId('shown')
const OTHER = toWebTerminalSurfaceTabId('other')
const NEW = toWebTerminalSurfaceTabId('new')
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_C = '33333333-3333-4333-8333-333333333333'
const reply = vi.fn()
let reveal: (request: TerminalPaneRevealRequest) => void

function tab(id: string): Tab {
  return {
    id,
    entityId: id,
    groupId: 'group',
    worktreeId: WT,
    contentType: 'terminal',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function terminalTab(id: string): TerminalTab {
  return {
    id,
    worktreeId: WT,
    ptyId: null,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function layout(...leafIds: [string, string?]): TerminalLayoutSnapshot {
  const [first, second] = leafIds
  const leaf = { type: 'leaf' as const, leafId: first }
  return {
    root: second
      ? {
          type: 'split',
          direction: 'vertical',
          first: leaf,
          second: { type: 'leaf', leafId: second }
        }
      : leaf,
    activeLeafId: first,
    expandedLeafId: null
  }
}

function drawnTabs(
  layouts: Record<string, TerminalLayoutSnapshot>,
  activeTabId = SHOWN
): Partial<AppState> {
  const ids = Object.keys(layouts)
  return {
    tabsByWorktree: { [WT]: ids.map(terminalTab) },
    unifiedTabsByWorktree: { [WT]: ids.map(tab) },
    groupsByWorktree: { [WT]: [{ id: 'group', worktreeId: WT, activeTabId, tabOrder: ids }] },
    terminalLayoutsByTabId: layouts
  }
}

const shownTabId = () => useAppStore.getState().groupsByWorktree[WT]?.[0]?.activeTabId

function request(tabId: string, leafId: string | null): void {
  reveal({
    requestId: 'r1',
    worktreeId: WT,
    tabId,
    leafId,
    executionHostId: toRuntimeExecutionHostId(ENV)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('window', {
    api: {
      ui: {
        onRevealTerminalPane: (listener: typeof reveal) => {
          reveal = listener
          return () => {}
        },
        replyTerminalPaneReveal: reply
      },
      runtimeEnvironments: { call: () => Promise.reject(new Error('disconnected')) }
    }
  })
  setFrameDrawnServerWorkspaces(ENV, new Set([WT]))
  useAppStore.setState({
    ...drawnTabs({ [SHOWN]: layout('a'), [OTHER]: layout('b') }),
    activeWorktreeId: WT,
    activeView: 'terminal',
    activeGroupIdByWorktree: { [WT]: 'group' },
    activeTabId: SHOWN,
    activeTabIdByWorktree: { [WT]: SHOWN }
  })
  registerTerminalPaneRevealIpcBridge([])
})

afterEach(() => {
  setFrameDrawnServerWorkspaces(ENV, new Set())
  resetWebSessionFocusIntentForTests()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('shows a server terminal this window has yet to draw, and answers once it does', async () => {
  request('new', 'c')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(reply).not.toHaveBeenCalled()

  showFramePatch(
    useAppStore,
    drawnTabs({ [SHOWN]: layout('a'), [OTHER]: layout('b'), [NEW]: layout('c') }),
    [WT]
  )
  await vi.advanceTimersByTimeAsync(0)

  expect(shownTabId()).toBe(NEW)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: true })
})

it('answers for a server chat only once this window draws and selects it', async () => {
  request('agent-session:chat', null)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(reply).not.toHaveBeenCalled()

  const chat: Tab = { ...tab('slot'), entityId: 'chat', contentType: 'agent-session' }
  showFramePatch(
    useAppStore,
    {
      unifiedTabsByWorktree: { [WT]: [tab(SHOWN), chat] },
      groupsByWorktree: {
        [WT]: [{ id: 'group', worktreeId: WT, activeTabId: SHOWN, tabOrder: [SHOWN, 'slot'] }]
      }
    },
    [WT]
  )
  await vi.advanceTimersByTimeAsync(0)

  expect(shownTabId()).toBe('slot')
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: true })
})

it('focuses a split this window has yet to draw in the tab it already shows', async () => {
  request('shown', 'c')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(reply).not.toHaveBeenCalled()

  showFramePatch(useAppStore, {
    terminalLayoutsByTabId: { [SHOWN]: layout('a', 'c'), [OTHER]: layout('b') }
  })
  await vi.advanceTimersByTimeAsync(0)

  expect(useAppStore.getState().terminalLayoutsByTabId[SHOWN]?.activeLeafId).toBe('c')
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: true })
})

it('answers for a tab with no pane tree yet only once its pane is drawn', async () => {
  useAppStore.setState({ terminalLayoutsByTabId: { [SHOWN]: layout('a') } })
  request('other', 'c')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(shownTabId()).toBe(OTHER)
  expect(reply).not.toHaveBeenCalled()

  showFramePatch(useAppStore, {
    terminalLayoutsByTabId: { [SHOWN]: layout('a'), [OTHER]: layout('c') }
  })
  await vi.advanceTimersByTimeAsync(0)

  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: true })
})

it('still shows the terminal when the shown group regains DOM focus before the frame', async () => {
  request('new', 'c')
  useAppStore.getState().focusGroup(WT, 'group')

  showFramePatch(
    useAppStore,
    drawnTabs({ [SHOWN]: layout('a'), [OTHER]: layout('b'), [NEW]: layout('c') }),
    [WT]
  )
  await vi.advanceTimersByTimeAsync(0)

  expect(shownTabId()).toBe(NEW)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: true })
})

it('leaves the tab the user picked meanwhile on screen and answers that the reveal failed', async () => {
  request('new', 'c')
  useAppStore.getState().setActiveTab(OTHER)

  showFramePatch(
    useAppStore,
    drawnTabs({ [SHOWN]: layout('a'), [OTHER]: layout('b'), [NEW]: layout('c') }, OTHER),
    [WT]
  )
  await vi.advanceTimersByTimeAsync(10_000)

  expect(shownTabId()).toBe(OTHER)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: false })
})

it.each([
  { name: 'terminal', open: () => captureTerminalCreateSelection(WT) },
  { name: 'split', open: () => beginWebRuntimeSplitFocusRequest({ environmentId: ENV }, WT) }
])('does not take over from a $name the user opens before the frame', async ({ open }) => {
  request('new', 'c')
  open()

  showFramePatch(
    useAppStore,
    drawnTabs({ [SHOWN]: layout('a'), [OTHER]: layout('b'), [NEW]: layout('c') }),
    [WT]
  )

  expect(shownTabId()).toBe(SHOWN)
})

it('answers for a pane behind an expanded sibling once that sibling is collapsed', async () => {
  const split = layout('a', 'c')
  const drawSplit = (expandedLeafId: string | null) =>
    useAppStore.setState({ terminalLayoutsByTabId: { [SHOWN]: { ...split, expandedLeafId } } })
  drawSplit('a')
  // A covered window: the frame stubbed above never runs.
  vi.stubGlobal('document', { visibilityState: 'hidden', querySelector: () => null })
  Object.assign(window, {
    dispatchEvent: ({ detail }: CustomEvent<FocusTerminalPaneDetail>) =>
      detail.collapseExpandedPane && drawSplit(null)
  })

  let expandedWhenAnswered: string | null | undefined
  reply.mockImplementationOnce(() => {
    expandedWhenAnswered = useAppStore.getState().terminalLayoutsByTabId[SHOWN]?.expandedLeafId
  })

  request('shown', 'c')
  await vi.advanceTimersByTimeAsync(0)

  expect(expandedWhenAnswered).toBeNull()
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: true })
})

it('does not expand a pane that only the paired host has expanded', async () => {
  const leafIds = [LEAF_A, LEAF_C].filter(isTerminalLeafId)
  const panes = leafIds.map((leafId, id) => ({ id, leafId, container: Object.create(null) }))
  const expandedPaneIdRef: { current: number | null } = { current: null }
  const drawSplit = (expandedLeafId: string | null) =>
    useAppStore.setState({
      terminalLayoutsByTabId: { [SHOWN]: { ...layout(LEAF_A, LEAF_C), expandedLeafId } }
    })
  const persistLayoutSnapshot = () =>
    drawSplit(expandedPaneIdRef.current === null ? null : leafIds[expandedPaneIdRef.current])
  drawSplit(LEAF_A)
  vi.stubGlobal('document', { visibilityState: 'hidden', querySelector: () => null })
  Object.assign(window, {
    dispatchEvent: ({ detail }: CustomEvent<FocusTerminalPaneDetail>) =>
      handleFocusTerminalPaneDetail(
        { ...detail, flashFocusedPane: false },
        {
          tabId: SHOWN,
          manager: {
            getNumericIdForLeaf: (leafId) =>
              panes.find((pane) => pane.leafId === leafId)?.id ?? null,
            getPanes: () => panes,
            setActivePane: () => {}
          },
          acknowledgeAgents: () => {},
          surfaceStaleAgentRow: () => {},
          expandedPaneIdRef,
          toggleExpandPane: (paneId) => {
            expandedPaneIdRef.current = expandedPaneIdRef.current === paneId ? null : paneId
            persistLayoutSnapshot()
          },
          persistLayoutSnapshot
        }
      )
  })

  request('shown', LEAF_C)
  await vi.advanceTimersByTimeAsync(0)

  expect(expandedPaneIdRef.current).toBeNull()
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: true })
})

it('does not switch tabs when the remote layout frame arrives after reveal times out', async () => {
  request('new', 'c')
  await vi.advanceTimersByTimeAsync(8_000)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: false })

  await vi.advanceTimersByTimeAsync(2_000)
  showFramePatch(
    useAppStore,
    drawnTabs({ [SHOWN]: layout('a'), [OTHER]: layout('b'), [NEW]: layout('c') }),
    [WT]
  )
  await vi.advanceTimersByTimeAsync(0)

  expect(shownTabId()).toBe(SHOWN)
})

it('skips switching workspaces or tabs when a queued reveal arrives past its deadline', async () => {
  activateAndRevealWorkspaceMock.mockClear()
  reveal({
    requestId: 'r-expired',
    worktreeId: WT,
    tabId: 'other',
    leafId: 'b',
    executionHostId: toRuntimeExecutionHostId(ENV),
    deadlineAtMs: Date.now() - 1
  })
  await vi.advanceTimersByTimeAsync(0)

  expect(activateAndRevealWorkspaceMock).not.toHaveBeenCalled()
  expect(shownTabId()).toBe(SHOWN)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r-expired', revealed: false })
})

it('cancels an in-flight reveal and clears its pending follow when main cancels it', async () => {
  request('new', 'c')
  await vi.advanceTimersByTimeAsync(2_000)
  expect(reply).not.toHaveBeenCalled()

  reveal({ requestId: 'r1', cancel: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: false })

  showFramePatch(
    useAppStore,
    drawnTabs({ [SHOWN]: layout('a'), [OTHER]: layout('b'), [NEW]: layout('c') }),
    [WT]
  )
  await vi.advanceTimersByTimeAsync(0)

  expect(shownTabId()).toBe(SHOWN)
})

it('records and clears WebSessionFocusIntent on timeout for mirrored (non-frame-drawn) chat and terminal reveals', async () => {
  setFrameDrawnServerWorkspaces(ENV, new Set())
  useAppStore.setState({
    repos: [
      {
        id: 'repo',
        path: '/srv/app',
        displayName: 'app',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: toRuntimeExecutionHostId(ENV)
      }
    ]
  })
  vi.stubGlobal('window', {
    api: {
      ui: {
        onRevealTerminalPane: (listener: typeof reveal) => {
          reveal = listener
          return () => {}
        },
        replyTerminalPaneReveal: reply
      },
      runtimeEnvironments: {
        call: () => Promise.resolve({ ok: true, result: {} })
      }
    }
  })
  const unsubs: (() => void)[] = []
  registerTerminalPaneRevealIpcBridge(unsubs)

  request('agent-session:chat-mirror', null)
  expect(peekWebSessionFocusIntent({ environmentId: ENV }, WT)).toMatchObject({
    hostTabId: 'agent-session:chat-mirror',
    expectedCurrentLocalTabId: SHOWN
  })
  await vi.advanceTimersByTimeAsync(8_000)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: false })
  expect(peekWebSessionFocusIntent({ environmentId: ENV }, WT)).toBeNull()

  reply.mockClear()
  await Promise.all([
    import('@/store/terminals/pty/legacy-relay-bridge-panes'),
    import('@/runtime/web-session-tabs-sync/identity/tracking-mappings')
  ])
  request('new', 'c')
  await vi.advanceTimersByTimeAsync(0)
  await Promise.resolve()
  await Promise.resolve()
  expect(peekWebSessionFocusIntent({ environmentId: ENV }, WT)).toMatchObject({
    hostTabId: 'new',
    leafId: 'c',
    expectedCurrentLocalTabId: SHOWN
  })
  await vi.advanceTimersByTimeAsync(8_000)
  expect(reply).toHaveBeenCalledWith({ requestId: 'r1', revealed: false })
  expect(peekWebSessionFocusIntent({ environmentId: ENV }, WT)).toBeNull()
  for (const unsub of unsubs) {
    unsub()
  }
})
