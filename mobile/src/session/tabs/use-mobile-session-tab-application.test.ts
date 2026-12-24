import { createElement } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../transport/connection/runtime-capability-probe', () => ({
  startRuntimeCapabilityProbe: () => () => {}
}))
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({ useHostUpdateToast: () => '' }))
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { TerminalWebViewHandle } from '../../terminal/webview/terminal-webview-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import type { PendingSessionSelection } from './pending-session-selection'
import { useMobileSessionTabApplication } from './use-mobile-session-tab-application'
import { useMobileSessionTabReconciliation } from './use-mobile-session-tab-reconciliation'
import { useMobileSessionTerminalCreateActions } from '../../terminal/session/creation/use-mobile-session-terminal-create-actions'
import { useMobileSessionTerminalList } from '../../terminal/session/inventory/use-mobile-session-terminal-list'
import type { TerminalRecord } from '../../terminal/session/inventory/mobile-terminal-records'
import { MobileTerminalDiagnostics } from '../../terminal/session/mobile-terminal-diagnostics'
import { TerminalResumeState } from '../../terminal/session/streaming/terminal-stream-resume'
import { useMobileSessionTerminalSubscription } from '../../terminal/session/streaming/use-mobile-session-terminal-subscription'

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
  // Only pty-3 has a ready WebView, so this is its stream.
  const terminalStreamRef: { current: ((event: unknown) => void) | null } = { current: null }
  const client = mountFixture<RpcClient>({
    sendRequest: (method) => onRequest(method),
    getState: () => 'connected',
    onStateChange: () => () => {},
    getLastConnectedAt: () => 0,
    subscribe: (_method, _params, onData) => {
      terminalStreamRef.current = onData
      return () => {}
    }
  })
  const state: {
    activeSessionTabId: string | null
    activeHandle: string | null
    sessionTabs: MobileSessionTab[]
    terminals: TerminalRecord[]
  } = { activeSessionTabId: null, activeHandle: null, sessionTabs: [], terminals: [] }
  const activeSessionTabIdRef: { current: string | null } = { current: null }
  const selectedSessionTabIdRef: { current: string | null } = { current: null }
  const activeHandleRef: { current: string | null } = { current: null }
  const activeSessionTabTypeRef: { current: MobileSessionTab['type'] | null } = { current: null }
  const pendingSelectionRef: { current: PendingSessionSelection | null } = { current: null }
  const sessionTabsRef: { current: MobileSessionTab[] } = { current: [] }
  const terminalsRef: { current: TerminalRecord[] } = { current: [] }
  const terminalUnsubsRef = { current: new Map<string, () => void>() }
  const unsubscribeTerminal = vi.fn((handle: string) => {
    terminalUnsubsRef.current.delete(handle)
  })
  let model!: ReturnType<typeof useMobileSessionTabApplication> &
    ReturnType<typeof useMobileSessionTerminalCreateActions> &
    ReturnType<typeof useMobileSessionTerminalList> &
    ReturnType<typeof useMobileSessionTabReconciliation>

  function Harness() {
    const scope = mountFixture<
      Parameters<typeof useMobileSessionTabApplication>[0] &
        Parameters<typeof useMobileSessionTerminalCreateActions>[0] &
        Parameters<typeof useMobileSessionTerminalList>[0] &
        Parameters<typeof useMobileSessionTerminalSubscription>[0] &
        Parameters<typeof useMobileSessionTabReconciliation>[0]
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
      terminalDiagnosticsRef: { current: new MobileTerminalDiagnostics() },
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
      webReadyHandlesRef: { current: new Set(['pty-3']) },
      terminalResume: new TerminalResumeState(),
      terminalRefs: { current: new Map() },
      terminalUnsubsRef,
      viewportResubscribeBudgetRef: {
        current: { forget: () => {}, notifyListedHandles: () => {} }
      },
      nativeChatStream: { notifyListedHandles: () => {}, hasTabsRecoveryNeed: () => false },
      nativeChatController: { isTabChatView: () => false, setTabView: () => {} },
      awaitingInitialRouteOpenRef: { current: false },
      explicitOpenHandlesRef: { current: new Set() },
      visibleTerminalHandlesRef: { current: [] },
      scheduleDelayedAction: () => {},
      showToast: () => {},
      unsubscribeTerminal,
      unsubscribeTerminalRef: { current: unsubscribeTerminal },
      fetchSessionTabs: async () => {},
      clientId: 'phone-1',
      routeShownRef: { current: true },
      viewportRef: { current: null },
      viewportMeasuredRef: { current: true },
      terminalFrameRef: { current: null },
      subscribingHandlesRef: { current: new Set() },
      initializedHandlesRef: { current: new Set() },
      leaseOnlyHandlesRef: { current: new Set() },
      terminalModesRef: { current: new Map() },
      layoutSeqRef: { current: new Map() },
      getTerminalRef: () => mountFixture<TerminalWebViewHandle>({}),
      signalTerminalInventoryRecovery: () => {},
      registerTerminalInventoryRecoveryAction: () => () => {},
      terminalInventoryRecoveryScope: 'wt-1',
      hasSenderSyncNeed: () => false,
      setBrowserScreencastSupported: () => {},
      setBrowserHostSupport: () => {},
      setAgentSessionHistorySupported: () => {},
      setAgentSessionHostSupport: () => {},
      setQuickCommandsSupported: () => {},
      setQuickCommandAgentPromptMaxLength: () => {},
      setShowQuickCommands: () => {}
    })
    Object.assign(scope, useMobileSessionTerminalSubscription(scope))
    const terminalList = useMobileSessionTerminalList(scope)
    const tabApplication = useMobileSessionTabApplication(scope)
    const tabReconciliation = useMobileSessionTabReconciliation(
      Object.assign(scope, terminalList, tabApplication)
    )
    const createActions = useMobileSessionTerminalCreateActions(scope)
    model = { ...terminalList, ...tabApplication, ...tabReconciliation, ...createActions }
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
    selectedSessionTabIdRef,
    pendingSelectionRef,
    terminalStreamRef,
    unsubscribeTerminal
  }
}

function createReplies(tab: MobileSessionTab, listedHandles: string[] = []) {
  return async (method: string): Promise<RpcResponse> => {
    if (method === 'session.tabs.createTerminal') {
      return { id: '1', ok: true, result: { tab } }
    }
    if (method === 'terminal.list') {
      const terminals = listedHandles.map((handle) => ({ handle, title: 'orca', isActive: false }))
      return { id: '2', ok: true, result: { terminals } }
    }
    throw new Error(`Unexpected RPC ${method}`)
  }
}

describe('a newly created terminal the host has not listed yet', () => {
  it.each(['pty-3', null])(
    'stays open across lagging snapshots and inventories (handle %s)',
    async (handle) => {
      const stale = [terminalTab('tab-1', 'pty-1', false), chatTab('chat-1', true)]
      const harness = mountCreateAndApplyHarness(
        createReplies(terminalTab('tab-3', handle, true), ['pty-1'])
      )
      act(() => void harness.model.applySessionTabs(snapshot(1, stale)))
      expect(harness.state.activeSessionTabId).toBe('chat-1')

      await act(async () => {
        await harness.model.handleCreateTerminal()
      })
      for (const version of [2, 3]) {
        await act(async () => {
          await harness.model.fetchTerminals()
        })
        act(() => void harness.model.applySessionTabs(snapshot(version, stale)))
        expect(harness.state.activeSessionTabId).toBe('tab-3')
        expect(harness.state.activeHandle).toBe(handle)
        // Terminal input is refused unless the active tab is in the strip.
        expect(harness.state.sessionTabs.map((tab) => tab.id)).toEqual(['tab-1', 'chat-1', 'tab-3'])
        expect(harness.state.terminals.map((terminal) => terminal.handle)).toEqual(
          handle ? ['pty-1', handle] : ['pty-1']
        )
      }
      expect(harness.unsubscribeTerminal).not.toHaveBeenCalledWith(handle)

      act(
        () =>
          void harness.model.applySessionTabs(
            snapshot(4, [
              terminalTab('tab-1', 'pty-1', false),
              chatTab('chat-1', false),
              terminalTab('tab-3', 'pty-3', true)
            ])
          )
      )
      expect(harness.state.activeSessionTabId).toBe('tab-3')
      expect(harness.state.activeHandle).toBe('pty-3')
      expect(harness.pendingSelectionRef.current).toBeNull()
    }
  )

  it.each([
    { stale: [chatTab('chat-1', true)], fallback: 'chat-1', handle: 'pty-ghost' },
    { stale: [], fallback: null, handle: 'pty-ghost' },
    { stale: [], fallback: null, handle: null }
  ])(
    'is released when it never appears (falls back to $fallback, handle $handle)',
    async ({ stale, fallback, handle }) => {
      const harness = mountCreateAndApplyHarness(
        createReplies(terminalTab('tab-ghost', handle, true), ['pty-1'])
      )
      act(() => void harness.model.applySessionTabs(snapshot(1, stale)))
      await act(async () => {
        await harness.model.handleCreateTerminal()
      })
      for (let version = 2; version <= 5; version += 1) {
        act(() => void harness.model.applySessionTabs(snapshot(version, stale)))
        expect(harness.state.activeSessionTabId).toBe('tab-ghost')
      }
      act(() => void harness.model.applySessionTabs(snapshot(6, stale)))
      await act(async () => {
        await harness.model.fetchTerminals()
      })
      // An empty strip keeps the stream for one snapshot after the pick clears.
      for (const version of [7, 8]) {
        act(() => void harness.model.applySessionTabs(snapshot(version, stale)))
      }
      expect(harness.state.activeSessionTabId).toBe(fallback)
      expect(harness.selectedSessionTabIdRef.current).toBe(fallback)
      expect(harness.state.activeHandle).toBeNull()
      expect(harness.state.sessionTabs).toEqual(stale)
      expect(harness.pendingSelectionRef.current).toBeNull()
    }
  )

  it.each([{ stale: [chatTab('chat-1', true)] }, { stale: [] }])(
    'keeps its live stream past the snapshot budget (stale tabs $stale.length)',
    async ({ stale }) => {
      const harness = mountCreateAndApplyHarness(
        createReplies(terminalTab('tab-3', 'pty-3', true), ['pty-1', 'pty-3'])
      )
      act(() => void harness.model.applySessionTabs(snapshot(1, stale)))
      await act(async () => {
        await harness.model.handleCreateTerminal()
      })
      for (let version = 2; version <= 7; version += 1) {
        await act(async () => {
          await harness.model.fetchTerminals()
        })
        act(() => void harness.model.applySessionTabs(snapshot(version, stale)))
        expect(harness.state.activeHandle).toBe('pty-3')
      }
      act(
        () =>
          void harness.model.applySessionTabs(snapshot(8, [terminalTab('tab-3', 'pty-3', true)]))
      )
      expect(harness.state.activeSessionTabId).toBe('tab-3')
      expect(harness.state.activeHandle).toBe('pty-3')
      expect(harness.unsubscribeTerminal).not.toHaveBeenCalledWith('pty-3')
    }
  )

  async function holdCreatedTerminal(listedHandles: string[]) {
    const stale = [terminalTab('tab-1', 'pty-1', false), chatTab('chat-1', true)]
    const harness = mountCreateAndApplyHarness(
      createReplies(terminalTab('tab-3', 'pty-3', true), listedHandles)
    )
    act(() => void harness.model.applySessionTabs(snapshot(1, stale)))
    await act(async () => {
      await harness.model.handleCreateTerminal()
    })
    act(() => void harness.model.applySessionTabs(snapshot(2, stale)))
    expect(harness.state.activeHandle).toBe('pty-3')
    return { harness, stale }
  }

  it('keeps asking a quiet host for the missing tab', async () => {
    const { harness, stale } = await holdCreatedTerminal(['pty-1', 'pty-3'])
    expect(harness.model.hasSessionTabsRecoveryNeed()).toBe(true)

    const listed = [...stale, terminalTab('tab-3', 'pty-3', false)]
    act(() => void harness.model.applySessionTabs(snapshot(3, listed)))
    expect(harness.model.hasSessionTabsRecoveryNeed()).toBe(false)
  })

  it.each([
    { event: 'end', activeTab: 'chat-1', activeHandle: null },
    { event: 'error', activeTab: 'tab-3', activeHandle: 'pty-3' }
  ])(
    'is released only when its stream proves it exited ($event)',
    async ({ event, activeTab, activeHandle }) => {
      const { harness, stale } = await holdCreatedTerminal(['pty-1'])
      act(() => harness.terminalStreamRef.current?.({ type: event }))
      for (let read = 0; read < 2; read += 1) {
        await act(async () => {
          await harness.model.fetchTerminals()
        })
      }
      act(() => void harness.model.applySessionTabs(snapshot(3, stale)))
      expect(harness.state.activeSessionTabId).toBe(activeTab)
      expect(harness.state.activeHandle).toBe(activeHandle)
    }
  )

  it('yields to an explicit host follow', async () => {
    const stale = [chatTab('chat-1', true)]
    const harness = mountCreateAndApplyHarness(
      createReplies(terminalTab('tab-ghost', 'pty-ghost', true))
    )
    act(() => void harness.model.applySessionTabs(snapshot(1, stale)))
    await act(async () => {
      await harness.model.handleCreateTerminal()
    })
    act(() => void harness.model.applySessionTabs(snapshot(2, stale, 'follow')))
    expect(harness.state.activeSessionTabId).toBe('chat-1')
    expect(harness.pendingSelectionRef.current).toBeNull()
  })

  it('is not kept once the host has listed it and it exits', async () => {
    const chat = chatTab('chat-1', true)
    const created = terminalTab('tab-3', 'pty-3', false)
    const harness = mountCreateAndApplyHarness(createReplies(created))
    act(() => void harness.model.applySessionTabs(snapshot(1, [chat, created])))
    await act(async () => {
      await harness.model.handleCreateTerminal()
    })
    act(() => void harness.model.applySessionTabs(snapshot(2, [])))
    expect(harness.state.sessionTabs).toEqual([])
    expect(harness.state.activeHandle).toBeNull()
  })
})
