import { createElement } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { mobileStructuredSessionStatusFeed } from '../native-chat/agent-session/mobile-structured-session-status-feed'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import {
  launchedSelection,
  pendingSelectionHandle,
  type PendingSessionSelection
} from './pending-session-selection'
import { useMobileSessionCloseActions } from './use-mobile-session-close-actions'
import { useMobileSessionTabApplication } from './use-mobile-session-tab-application'
import { UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH } from '../../../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalRecord } from '../../terminal/session/inventory/mobile-terminal-records'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function terminalTab(id: string, handle: string, isActive: boolean): MobileSessionTab {
  return { type: 'terminal', id, title: 'Terminal', terminal: handle, isActive }
}

function snapshot(
  version: number,
  tabs: MobileSessionTab[],
  publicationEpoch = 'host-epoch'
): SessionTabsResult {
  return mountFixture<SessionTabsResult>({
    worktree: 'wt-1',
    publicationEpoch,
    snapshotVersion: version,
    tabs
  })
}

function mountSession(pendingSelection: PendingSessionSelection | null) {
  let replyToClose: (response: RpcResponse) => void = () => {}
  const client = mountFixture<RpcClient>({
    sendRequest: () =>
      new Promise<RpcResponse>((resolve) => {
        replyToClose = resolve
      }),
    getState: () => 'connected',
    onStateChange: () => () => {},
    getLastConnectedAt: () => 0
  })
  const state: { activeHandle: string | null } = { activeHandle: null }
  const pendingSelectionRef: { current: PendingSessionSelection | null } = { current: null }
  const activeHandleRef: { current: string | null } = { current: null }
  const sessionTabsRef: { current: MobileSessionTab[] } = { current: [] }
  const terminalsRef: { current: TerminalRecord[] } = { current: [] }
  let model!: ReturnType<typeof useMobileSessionCloseActions> &
    ReturnType<typeof useMobileSessionTabApplication>
  function Harness() {
    const scope = mountFixture<
      Parameters<typeof useMobileSessionTabApplication>[0] &
        Parameters<typeof useMobileSessionCloseActions>[0]
    >({
      hostId: 'host-1',
      worktreeId: 'wt-1',
      client,
      clientRef: { current: null },
      setTerminals: () => {},
      setSessionTabs: () => {},
      setFileDocs: () => {},
      setMarkdownDocs: () => {},
      setTerminalsLoaded: () => {},
      setActiveSessionTabId: () => {},
      setActiveHandle: (value) => {
        state.activeHandle = typeof value === 'function' ? value(state.activeHandle) : value
      },
      setCreating: () => {},
      setSplitTerminalHandles: () => {},
      sessionTabsRef,
      terminalsRef,
      activeHandleRef,
      activeSessionTabIdRef: { current: null },
      pendingSelectionRef,
      appliedSnapshotMarkerRef: { current: { epoch: null, version: 0 } },
      appliedSessionTabsRevisionRef: { current: 0 },
      closedTabTombstonesRef: { current: new Map() },
      closingTerminalTabsRef: { current: new Set() },
      terminalRowHandlesRef: { current: new Map() },
      selectedSessionTabIdRef: { current: null },
      tabSwitchSeqRef: { current: 0 },
      markdownDocsRef: { current: new Map() },
      terminalDiagnosticsRef: { current: { tabsApplied: () => {} } },
      activeSessionTabTypeRef: { current: null },
      pendingBrowserFocusPageIdRef: { current: null },
      initialSessionAutoCreateRef: { current: { sawSessionTabs: false } },
      lastKnownTerminalCountRef: { current: 0 },
      creatingTerminalRef: { current: null },
      terminalRefs: { current: new Map() },
      forgetLastSessionTab: () => {},
      subscribeToTerminal: () => true,
      unsubscribeTerminal: () => {},
      showToast: () => {}
    })
    model = { ...useMobileSessionTabApplication(scope), ...useMobileSessionCloseActions(scope) }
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
  act(() => {
    model.applySessionTabs(snapshot(1, [terminalTab('tab-1', 'pty-1', true)]))
  })
  pendingSelectionRef.current = pendingSelection
  return {
    model,
    state,
    pendingSelectionRef,
    activeHandleRef,
    sessionTabsRef,
    terminalsRef,
    reply: (response: RpcResponse) => replyToClose(response)
  }
}

// The host can publish the empty strip before it answers the close (#48612).
async function closeLastTerminalBehindEmptySnapshot(pick: PendingSessionSelection | null) {
  const { model, state, reply } = mountSession(pick)
  expect(state.activeHandle).toBe('pty-1')

  let closing!: Promise<boolean>
  act(() => {
    closing = model.handleCloseSessionTab(terminalTab('tab-1', 'pty-1', true))
  })
  act(() => {
    model.applySessionTabs(snapshot(2, []))
  })
  await act(async () => {
    reply({ id: '1', ok: true, result: { closed: true } })
    await closing
  })
  expect(state.activeHandle).toBeNull()

  act(() => {
    model.applySessionTabs(snapshot(3, []))
  })
  expect(state.activeHandle).toBeNull()
}

it('shows the empty session after the last terminal closes', async () => {
  await closeLastTerminalBehindEmptySnapshot(null)
})

it('shows the empty session after closing a terminal the phone just picked', async () => {
  await closeLastTerminalBehindEmptySnapshot({ kind: 'terminal', handle: 'pty-1', tabId: 'tab-1' })
})

it('clears the rebound handle after the last terminal closes', async () => {
  const { model, state, reply } = mountSession(null)
  const closing = model.handleCloseSessionTab(terminalTab('tab-1', 'pty-1', true))

  act(() => {
    model.applySessionTabs(snapshot(2, [terminalTab('tab-1', 'pty-2', true)]))
  })
  expect(state.activeHandle).toBe('pty-2')
  act(() => {
    model.applySessionTabs(snapshot(3, []))
  })
  await act(async () => {
    reply({ id: '1', ok: true, result: { closed: true } })
    await closing
  })

  expect(state.activeHandle).toBeNull()
})

it('preserves a created terminal when the rebound tab closes', async () => {
  const { model, state, pendingSelectionRef, activeHandleRef, reply } = mountSession(null)
  const closing = model.handleCloseSessionTab(terminalTab('tab-1', 'pty-1', true))

  act(() => {
    model.applySessionTabs(snapshot(2, [terminalTab('tab-1', 'pty-2', true)]))
  })
  activeHandleRef.current = state.activeHandle = 'pty-3'
  pendingSelectionRef.current = { kind: 'terminal', handle: 'pty-3', tabId: 'tab-2' }
  act(() => {
    model.applySessionTabs(snapshot(3, []))
  })
  await act(async () => {
    reply({ id: '1', ok: true, result: { closed: true } })
    await closing
  })

  expect(state.activeHandle).toBe('pty-3')
})

it('clears a handle rebound before closing from a stale tab snapshot', async () => {
  const { model, state, reply } = mountSession(null)
  const staleTab = terminalTab('tab-1', 'pty-1', true)

  act(() => {
    model.applySessionTabs(snapshot(2, [terminalTab('tab-1', 'pty-2', true)]))
  })
  expect(state.activeHandle).toBe('pty-2')

  const closing = model.handleCloseSessionTab(staleTab)
  act(() => {
    model.applySessionTabs(snapshot(3, []))
  })
  await act(async () => {
    reply({ id: '1', ok: true, result: { closed: true } })
    await closing
  })

  expect(state.activeHandle).toBeNull()
})

it('shows the empty session when the last terminal exits on the host', () => {
  const { model, state } = mountSession(null)

  act(() => {
    model.applySessionTabs(snapshot(2, []))
  })

  expect(state.activeHandle).toBeNull()
})

// Older hosts without placeholder settling deliver unpublished frames; they cannot prove the terminal exited (#11637).
it.each<PendingSessionSelection | null>([
  null,
  { kind: 'terminal', handle: 'pty-1', tabId: 'tab-1' }
])('keeps the terminal when an unpublished placeholder strip is empty (pick %o)', (pick) => {
  const { model, state, pendingSelectionRef } = mountSession(pick)

  act(() => {
    model.applySessionTabs(snapshot(2, [], UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH))
  })

  expect(state.activeHandle).toBe('pty-1')
  expect(pendingSelectionHandle(pendingSelectionRef.current)).toBe(pendingSelectionHandle(pick))
})

it('shows the empty session when a terminal the phone just picked exits on the host', () => {
  const { model, state } = mountSession({ kind: 'terminal', handle: 'pty-1', tabId: 'tab-1' })

  act(() => {
    model.applySessionTabs(snapshot(2, []))
  })

  expect(state.activeHandle).toBeNull()
})

it('keeps a created terminal when an empty snapshot beats its tab', () => {
  const { model, state, pendingSelectionRef, activeHandleRef } = mountSession(null)
  act(() => {
    model.applySessionTabs(snapshot(2, []))
  })

  activeHandleRef.current = state.activeHandle = 'pty-2'
  pendingSelectionRef.current = { kind: 'terminal', handle: 'pty-2', tabId: 'tab-2' }
  act(() => {
    model.applySessionTabs(snapshot(3, []))
  })

  expect(state.activeHandle).toBe('pty-2')
})

it('keeps a created terminal when an empty snapshot beats its placed tab', () => {
  const session = mountSession(null)
  act(() => {
    session.model.applySessionTabs(snapshot(2, []))
  })

  // Grouped-placement creates place the tab and terminal record before the host lists them.
  session.sessionTabsRef.current = [terminalTab('tab-2', 'pty-2', true)]
  session.terminalsRef.current = [{ handle: 'pty-2', title: 'Terminal', isActive: true }]
  session.activeHandleRef.current = session.state.activeHandle = 'pty-2'
  session.pendingSelectionRef.current = { kind: 'terminal', handle: 'pty-2', tabId: 'tab-2' }
  act(() => {
    session.model.applySessionTabs(snapshot(3, []))
  })

  expect(session.state.activeHandle).toBe('pty-2')
})

it('keeps the terminal while a launch waits for its tab', () => {
  const { model, state } = mountSession(launchedSelection('launch-1', {}, null))

  act(() => {
    model.applySessionTabs(snapshot(2, []))
  })

  expect(state.activeHandle).toBe('pty-1')
})

function mountChatRenameSession(options: {
  hostCapabilities: readonly string[]
  sendRequest: RpcClient['sendRequest']
  initialStatusNote?: { conversationName: string | null; conversationNameSource?: 'user' }
}) {
  let connState: ConnectionState = 'connected'
  const stateListeners = new Set<(state: ConnectionState) => void>()
  const statusFrameListeners: ((frame: unknown) => void)[] = []
  const client = mountFixture<RpcClient>({
    sendRequest: options.sendRequest,
    subscribe: (method: string, _params: unknown, onEvent: (frame: unknown) => void) => {
      if (method === 'agentSession.subscribeStatus') {
        statusFrameListeners.push(onEvent)
      }
      return () => {}
    },
    getState: () => connState,
    onStateChange: (listener: (state: ConnectionState) => void) => {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    },
    getLastConnectedAt: () => 0
  })
  const feed = mobileStructuredSessionStatusFeed(client)
  const unsubscribeFeed = feed.subscribe(() => {})
  if (options.initialStatusNote) {
    const frame = {
      type: 'snapshot',
      sessions: [],
      conversationNames: [
        {
          sessionId: 'sess-1',
          conversationName: options.initialStatusNote.conversationName,
          forkedFrom: null,
          ...(options.initialStatusNote.conversationNameSource === 'user'
            ? { conversationNameSource: 'user' as const }
            : {})
        }
      ]
    }
    statusFrameListeners.forEach((listener) => listener(frame))
  }
  let model!: ReturnType<typeof useMobileSessionCloseActions>
  let renameTarget: Parameters<typeof useMobileSessionCloseActions>[0]['renameTarget'] = {
    sessionId: 'sess-1',
    title: options.initialStatusNote?.conversationName ?? 'Claude'
  }
  function Harness() {
    const scope = mountFixture<Parameters<typeof useMobileSessionCloseActions>[0]>({
      hostId: 'host-1',
      worktreeId: 'wt-1',
      client,
      setTerminals: () => {},
      terminalsRef: { current: [] },
      setSessionTabs: () => {},
      setFileDocs: () => {},
      setMarkdownDocs: () => {},
      sessionTabsRef: { current: [] },
      forgetLastSessionTab: () => {},
      closedTabTombstonesRef: { current: new Map() },
      closingTerminalTabsRef: { current: new Set() },
      terminalRowHandlesRef: { current: new Map() },
      setActiveHandle: () => {},
      setActiveSessionTabId: () => {},
      activeSessionTabIdRef: { current: null },
      selectedSessionTabIdRef: { current: null },
      renameTarget,
      setRenameTarget: (next) => {
        renameTarget = typeof next === 'function' ? next(renameTarget) : next
      },
      terminalRefs: { current: new Map() },
      activeHandleRef: { current: null },
      activeSessionTabTypeRef: { current: null },
      pendingSelectionRef: { current: null },
      pendingBrowserFocusPageIdRef: { current: null },
      scheduleDelayedAction: () => {},
      unsubscribeTerminal: () => {},
      subscribeToTerminal: () => true,
      fetchTerminals: async () => true,
      fetchSessionTabs: async () => {},
      showToast: () => {},
      switchSessionTab: () => {},
      switchSessionTabRef: { current: null }
    })
    model = useMobileSessionCloseActions(scope)
    return null
  }
  const gates = mountFixture<HostStatusGates>({ hostCapabilities: [...options.hostCapabilities] })
  act(() => {
    renderer = create(
      createElement(
        QueryClientProvider,
        { client: createOrcaQueryClient() },
        createElement(HostStatusGatesContext.Provider, { value: gates }, createElement(Harness))
      )
    )
  })
  const setConnState = (next: ConnectionState) => {
    connState = next
    act(() => {
      stateListeners.forEach((listener) => listener(next))
    })
  }
  return {
    model: () => model,
    setConnState,
    cleanup: () => unsubscribeFeed()
  }
}

it('preserves a newer desktop rename when an ambiguous-delivery phone rename confirms on reconnect', async () => {
  let hostName = 'Original'
  let hostSource: 'user' | null = 'user'
  let attempt = 0
  const session = mountChatRenameSession({
    hostCapabilities: [AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY],
    initialStatusNote: { conversationName: 'Original', conversationNameSource: 'user' },
    sendRequest: async (method, params) => {
      attempt += 1
      if (attempt === 1) {
        // Original send landed, then reply dropped while desktop renamed the chat.
        hostName = 'Desktop Name'
        hostSource = 'user'
        session.setConnState('disconnected')
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
      }
      expect(method).toBe('agentSession.rename')
      const body = typeof params === 'object' && params !== null ? params : {}
      const name = 'name' in body && typeof body.name === 'string' ? body.name : ''
      const expectedName =
        'expectedName' in body &&
        (typeof body.expectedName === 'string' || body.expectedName === null)
          ? body.expectedName
          : undefined
      const expectedNameSource =
        'expectedNameSource' in body &&
        (body.expectedNameSource === 'user' || body.expectedNameSource === null)
          ? body.expectedNameSource
          : undefined
      const matches =
        hostSource !== 'user' ||
        ((expectedName === undefined || hostName === expectedName) &&
          (expectedNameSource === undefined || hostSource === expectedNameSource))
      if (matches) {
        hostName = name
        hostSource = 'user'
      }
      return { id: String(attempt), ok: true, result: { name: hostName, applied: matches } }
    }
  })
  try {
    const renaming = session.model().handleRename('Phone Name')
    await act(async () => {
      await Promise.resolve()
    })
    session.setConnState('connected')
    await expect(renaming).rejects.toThrow('The chat was renamed elsewhere.')
    expect(hostName).toBe('Desktop Name')
  } finally {
    session.cleanup()
  }
})

it('preserves a newer desktop rename on older hosts without expectedName support during lost-reply confirm', async () => {
  let hostName = 'Original'
  let attempt = 0
  const session = mountChatRenameSession({
    hostCapabilities: [],
    initialStatusNote: { conversationName: 'Original', conversationNameSource: 'user' },
    sendRequest: async (method, params) => {
      attempt += 1
      if (attempt === 1) {
        hostName = 'Desktop Name'
        session.setConnState('disconnected')
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
      }
      if (method === 'agentSession.rename') {
        if (
          typeof params === 'object' &&
          params !== null &&
          'name' in params &&
          typeof params.name === 'string'
        ) {
          hostName = params.name
        }
        return { id: String(attempt), ok: true, result: { name: hostName, applied: true } }
      }
      return {
        id: String(attempt),
        ok: true,
        result: {
          tabs: [
            {
              type: 'agent-session',
              id: 'agent-session:sess-1',
              sessionId: 'sess-1',
              title: hostName
            }
          ]
        }
      }
    }
  })
  try {
    const renaming = session.model().handleRename('Phone Name')
    await act(async () => {
      await Promise.resolve()
    })
    session.setConnState('connected')
    await expect(renaming).rejects.toThrow('Try again.')
    expect(hostName).toBe('Desktop Name')
  } finally {
    session.cleanup()
  }
})
