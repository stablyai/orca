import { createElement } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({ useHostUpdateToast: () => '' }))
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import {
  LAUNCHED_SELECTION_SNAPSHOT_BUDGET,
  type PendingSessionSelection
} from './pending-session-selection'
import { useMobileSessionTabApplication } from './use-mobile-session-tab-application'
import { useMobileSessionTerminalCreateActions } from '../../terminal/session/creation/use-mobile-session-terminal-create-actions'
import { useMobileSessionTerminalList } from '../../terminal/session/inventory/use-mobile-session-terminal-list'
import type { TerminalRecord } from '../../terminal/session/inventory/mobile-terminal-records'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function chatTab(id: string, isActive: boolean): MobileSessionTab {
  return {
    type: 'agent-session',
    id,
    title: 'Agent',
    sessionId: `session-${id}`,
    agent: 'antigravity',
    isActive
  }
}

function terminalTab(id: string, handle: string | null, isActive: boolean): MobileSessionTab {
  return { type: 'terminal', id, title: 'orca', terminal: handle, isActive }
}

function snapshot(
  version: number,
  tabs: MobileSessionTab[],
  navigationIntent?: 'follow'
): SessionTabsResult {
  return mountFixture<SessionTabsResult>({
    worktree: 'wt-1',
    publicationEpoch: 'host-epoch',
    snapshotVersion: version,
    tabs,
    ...(navigationIntent ? { navigationIntent } : {})
  })
}

function mountCreateAndApplyHarness(onRequest: (method: string) => Promise<RpcResponse>) {
  const client = mountFixture<RpcClient>({
    sendRequest: (method) => onRequest(method),
    getState: () => 'connected',
    onStateChange: () => () => {},
    getLastConnectedAt: () => 0
  })
  const state = {
    activeSessionTabId: null as string | null,
    activeHandle: null as string | null,
    sessionTabs: [] as MobileSessionTab[],
    terminals: [] as TerminalRecord[]
  }
  const activeSessionTabIdRef = { current: null as string | null }
  const selectedSessionTabIdRef = { current: null as string | null }
  const activeHandleRef = { current: null as string | null }
  const activeSessionTabTypeRef = { current: null as MobileSessionTab['type'] | null }
  const pendingSelectionRef = { current: null as PendingSessionSelection | null }
  const sessionTabsRef = { current: [] as MobileSessionTab[] }
  const terminalsRef = { current: [] as TerminalRecord[] }
  const terminalUnsubsRef = { current: new Map<string, () => void>() }
  const subscribeToTerminal = vi.fn((handle: string) => {
    terminalUnsubsRef.current.set(handle, () => {})
    return true
  })
  const unsubscribeTerminal = vi.fn((handle: string) => {
    terminalUnsubsRef.current.delete(handle)
  })
  let model!: ReturnType<typeof useMobileSessionTabApplication> &
    ReturnType<typeof useMobileSessionTerminalCreateActions> &
    ReturnType<typeof useMobileSessionTerminalList>

  function Harness() {
    const scope = mountFixture<
      Parameters<typeof useMobileSessionTabApplication>[0] &
        Parameters<typeof useMobileSessionTerminalCreateActions>[0] &
        Parameters<typeof useMobileSessionTerminalList>[0]
    >({
      hostId: 'host-1',
      worktreeId: 'wt-1',
      client,
      clientRef: { current: client },
      hostCapabilities: [SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY],
      connState: 'connected',
      setTerminals: (update) => {
        state.terminals = typeof update === 'function' ? update(state.terminals) : update
      },
      terminalsRef,
      setSessionTabs: (update) => {
        state.sessionTabs = typeof update === 'function' ? update(state.sessionTabs) : update
      },
      sessionTabsRef,
      setFileDocs: () => {},
      setMarkdownDocs: () => {},
      setTerminalsLoaded: () => {},
      activeSessionTabId: state.activeSessionTabId,
      setActiveSessionTabId: (update) => {
        state.activeSessionTabId =
          typeof update === 'function' ? update(state.activeSessionTabId) : update
      },
      setActiveHandle: (update) => {
        state.activeHandle = typeof update === 'function' ? update(state.activeHandle) : update
      },
      setCreating: () => {},
      setCreateError: () => {},
      setSplitTerminalHandles: () => {},
      setTerminalKeyboardMetrics: () => {},
      setTerminalModes: () => {},
      activeSessionTabIdRef,
      selectedSessionTabIdRef,
      activeHandleRef,
      activeSessionTabTypeRef,
      pendingSelectionRef,
      appliedSnapshotMarkerRef: { current: { epoch: null, version: 0 } },
      appliedSessionTabsRevisionRef: { current: 0 },
      closedTabTombstonesRef: { current: new Map() },
      closingTerminalTabsRef: { current: new Set() },
      terminalRowHandlesRef: { current: new Map() },
      tabSwitchSeqRef: { current: 0 },
      markdownDocsRef: { current: new Map() },
      terminalDiagnosticsRef: { current: { tabsApplied: () => {} } },
      pendingBrowserFocusPageIdRef: { current: null },
      initialSessionAutoCreateRef: { current: { sawSessionTabs: false } },
      lastKnownTerminalCountRef: { current: 0 },
      creatingTerminalRef: { current: null },
      deviceTokenRef: { current: null },
      showNativeChatRef: { current: false },
      ptyModesRef: { current: new Map() },
      terminalCwdRef: { current: new Map() },
      subscribeSeqRef: { current: new Map() },
      initialModesSeenRef: { current: new Set() },
      webReadyHandlesRef: { current: new Set() },
      terminalResume: { forget: () => {} },
      terminalRefs: { current: new Map() },
      terminalUnsubsRef,
      viewportResubscribeBudgetRef: {
        current: { forget: () => {}, notifyListedHandles: () => {} }
      },
      nativeChatStream: { notifyListedHandles: () => {} },
      nativeChatController: { isTabChatView: () => false, setTabView: () => {} },
      awaitingInitialRouteOpenRef: { current: false },
      explicitOpenHandlesRef: { current: new Set() },
      visibleTerminalHandlesRef: { current: [] },
      scheduleDelayedAction: () => {},
      showToast: () => {},
      subscribeToTerminal,
      unsubscribeTerminal,
      fetchSessionTabs: async () => {}
    })
    const terminalList = useMobileSessionTerminalList(scope)
    const tabApplication = useMobileSessionTabApplication(scope)
    const createActions = useMobileSessionTerminalCreateActions(scope)
    model = { ...terminalList, ...tabApplication, ...createActions }
    return null
  }

  const gates = mountFixture<HostStatusGates>({ hostCapabilities: [] })
  act(() => {
    renderer = create(
      createElement(
        QueryClientProvider,
        { client: createOrcaQueryClient() },
        createElement(HostStatusGatesContext.Provider, { value: gates }, createElement(Harness))
      )
    )
  })
  return {
    model,
    state,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    activeHandleRef,
    pendingSelectionRef,
    terminalsRef,
    subscribeToTerminal,
    unsubscribeTerminal
  }
}

describe('useMobileSessionTabApplication newly created terminal selection', () => {
  it('does not bounce back to the previous chat tab when stale tab/terminal snapshots arrive before the new terminal is published', async () => {
    const initialTabs = [terminalTab('tab-1', 'pty-1', false), chatTab('chat-1', true)]
    const harness = mountCreateAndApplyHarness(async (method) => {
      if (method === 'session.tabs.createTerminal') {
        return {
          id: '1',
          ok: true,
          result: { tab: terminalTab('tab-3', 'pty-3', true) }
        }
      }
      if (method === 'terminal.list') {
        // Stale terminal inventory that does not list the brand-new PTY yet.
        return {
          id: '2',
          ok: true,
          result: {
            terminals: [{ handle: 'pty-1', title: 'orca', isActive: false }]
          }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })

    act(() => {
      harness.model.applySessionTabs(snapshot(1, initialTabs))
    })
    expect(harness.state.activeSessionTabId).toBe('chat-1')
    expect(harness.selectedSessionTabIdRef.current).toBe('chat-1')

    await act(async () => {
      await harness.model.handleCreateTerminal()
    })
    expect(harness.state.activeSessionTabId).toBe('tab-3')
    expect(harness.selectedSessionTabIdRef.current).toBe('tab-3')
    expect(harness.state.activeHandle).toBe('pty-3')
    expect(harness.terminalsRef.current.some((t) => t.handle === 'pty-3')).toBe(true)

    // A lagging terminal.list must not prune or delete the newly created PTY.
    await act(async () => {
      await harness.model.fetchTerminals()
    })
    expect(harness.unsubscribeTerminal).not.toHaveBeenCalledWith('pty-3')
    expect(harness.terminalsRef.current.some((t) => t.handle === 'pty-3')).toBe(true)

    // A lagging 2-tab snapshot must not bounce back to chat-1 or clear pendingSelection.
    act(() => {
      harness.model.applySessionTabs(snapshot(2, initialTabs))
    })
    expect(harness.state.activeSessionTabId).toBe('tab-3')
    expect(harness.selectedSessionTabIdRef.current).toBe('tab-3')
    expect(harness.state.activeHandle).toBe('pty-3')
    expect(harness.unsubscribeTerminal).not.toHaveBeenCalledWith('pty-3')

    // When the real 3-tab snapshot arrives, mobile lands cleanly on tab-3 and stays there.
    act(() => {
      harness.model.applySessionTabs(
        snapshot(3, [
          terminalTab('tab-1', 'pty-1', false),
          chatTab('chat-1', false),
          terminalTab('tab-3', 'pty-3', true)
        ])
      )
    })
    expect(harness.state.activeSessionTabId).toBe('tab-3')
    expect(harness.selectedSessionTabIdRef.current).toBe('tab-3')
    expect(harness.state.activeHandle).toBe('pty-3')
    expect(harness.pendingSelectionRef.current).toBeNull()
  })

  it('holds a newly created pending-handle terminal (terminal: null) across a stale snapshot until it lands', async () => {
    const initialTabs = [chatTab('chat-1', true)]
    const harness = mountCreateAndApplyHarness(async (method) => {
      if (method === 'session.tabs.createTerminal') {
        return {
          id: '1',
          ok: true,
          result: { tab: terminalTab('tab-2', null, true) }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })

    act(() => {
      harness.model.applySessionTabs(snapshot(1, initialTabs))
    })
    await act(async () => {
      await harness.model.handleCreateTerminal()
    })
    expect(harness.state.activeSessionTabId).toBe('tab-2')

    act(() => {
      harness.model.applySessionTabs(snapshot(2, initialTabs))
    })
    expect(harness.state.activeSessionTabId).toBe('tab-2')
    expect(harness.selectedSessionTabIdRef.current).toBe('tab-2')

    act(() => {
      harness.model.applySessionTabs(
        snapshot(3, [chatTab('chat-1', false), terminalTab('tab-2', 'pty-2', true)])
      )
    })
    expect(harness.state.activeSessionTabId).toBe('tab-2')
    expect(harness.state.activeHandle).toBe('pty-2')
    expect(harness.pendingSelectionRef.current).toBeNull()
  })

  it('falls back cleanly when a created terminal never appears within the snapshot budget or host commands follow', async () => {
    const initialTabs = [chatTab('chat-1', true)]
    const harness = mountCreateAndApplyHarness(async (method) => {
      if (method === 'session.tabs.createTerminal') {
        return {
          id: '1',
          ok: true,
          result: { tab: terminalTab('tab-ghost', 'pty-ghost', true) }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })

    act(() => {
      harness.model.applySessionTabs(snapshot(1, initialTabs))
    })
    await act(async () => {
      await harness.model.handleCreateTerminal()
    })

    for (let i = 0; i < LAUNCHED_SELECTION_SNAPSHOT_BUDGET - 1; i += 1) {
      act(() => {
        harness.model.applySessionTabs(snapshot(2 + i, initialTabs))
      })
      expect(harness.state.activeSessionTabId).toBe('tab-ghost')
    }
    // Exhausting the snapshot budget releases the ghost hold back to host truth.
    act(() => {
      harness.model.applySessionTabs(snapshot(2 + LAUNCHED_SELECTION_SNAPSHOT_BUDGET, initialTabs))
    })
    expect(harness.state.activeSessionTabId).toBe('chat-1')
    expect(harness.selectedSessionTabIdRef.current).toBe('chat-1')
    expect(harness.pendingSelectionRef.current).toBeNull()

    // Explicit host follow supersedes an active creation hold immediately.
    await act(async () => {
      await harness.model.handleCreateTerminal()
    })
    expect(harness.state.activeSessionTabId).toBe('tab-ghost')
    act(() => {
      harness.model.applySessionTabs(
        snapshot(10 + LAUNCHED_SELECTION_SNAPSHOT_BUDGET, initialTabs, 'follow')
      )
    })
    expect(harness.state.activeSessionTabId).toBe('chat-1')
    expect(harness.pendingSelectionRef.current).toBeNull()
  })
})
