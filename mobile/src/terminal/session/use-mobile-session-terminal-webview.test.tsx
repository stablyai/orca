import { createElement, useEffect, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useMobileNativeChatInputLease } from '../../session/native-chat/composer/field/use-mobile-native-chat-input-lease'
import { useMobileNativeChatTerminalStream } from '../../session/native-chat/conversation/use-mobile-native-chat-terminal-stream'
import { useMobileSessionTerminalSubscriptionFoundation } from './streaming/use-mobile-session-terminal-subscription-foundation'
import { useMobileSessionTerminalSubscription } from './streaming/use-mobile-session-terminal-subscription'
import { useMobileSessionTerminalWebview } from './use-mobile-session-terminal-webview'

vi.mock('../../worktree/execution-hosts/use-workspace-client', () => ({
  useRouteCapability: () => false
}))

function createMockRpcClient() {
  const subscribers: {
    method: string
    params: unknown
    onData: (result: unknown) => void
    unsubscribed: boolean
  }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcClient surface for terminal subscription lifecycle test
  const client = {
    getState: () => 'connected',
    subscribe: vi.fn((method: string, params: unknown, onData: (r: unknown) => void) => {
      const entry = { method, params, onData, unsubscribed: false }
      subscribers.push(entry)
      return () => {
        entry.unsubscribed = true
      }
    }),
    sendRequest: vi.fn(async () => ({})),
    onStateChange: vi.fn(() => () => {}),
    close: vi.fn(),
    notifyForeground: vi.fn()
  } as unknown as RpcClient
  return { client, subscribers }
}

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.clearAllMocks()
})

type Snapshot = {
  lockReason: string | null
  ready: boolean
  subscribedHandles: string[]
}

function Harness(props: {
  client: RpcClient | null
  connState: ConnectionState
  activeHandle: string
  showNativeChat: boolean
  onSnapshot: (snap: Snapshot) => void
}) {
  const { client, connState, activeHandle, showNativeChat, onSnapshot } = props
  const lease = useMobileNativeChatInputLease({
    activeHandle,
    connected: connState === 'connected'
  })
  const refs = useRef({
    markdownDocs: new Map(),
    fileDocs: new Map(),
    terminalGestureInputBucketsRef: { current: new Map() },
    terminalGestureInputQueuesRef: { current: new Map() },
    terminalGestureInputInFlightRef: { current: new Set() },
    terminalCwdRef: { current: new Map<string, string>() },
    terminalRefs: { current: new Map() },
    terminalUnsubsRef: { current: new Map<string, () => void>() },
    subscribingHandlesRef: { current: new Set<string>() },
    leaseOnlyHandlesRef: { current: new Set<string>() },
    initializedHandlesRef: { current: new Set<string>() },
    terminalDiagnosticsRef: {
      current: {
        streamSkipped: vi.fn(),
        streamArmed: vi.fn(),
        firstStreamEvent: vi.fn(),
        streamScrollback: vi.fn(),
        streamResized: vi.fn(),
        viewportMeasured: vi.fn(),
        terminalUnsubscribed: vi.fn(),
        clearTerminalCache: vi.fn(),
        webViewRef: vi.fn(),
        webViewReady: vi.fn()
      }
    },
    viewportResubscribeBudgetRef: {
      current: { observeResize: vi.fn(), clear: vi.fn() }
    },
    webReadyHandlesRef: { current: new Set<string>() },
    activeHandleRef: { current: activeHandle },
    visibleTerminalHandlesRef: { current: [activeHandle] },
    terminalPaneViewportsRef: { current: new Map() },
    subscribeSeqRef: { current: new Map<string, number>() },
    layoutSeqRef: { current: new Map<string, number>() },
    showNativeChatRef: { current: showNativeChat },
    routeShownRef: { current: true },
    viewportRef: { current: { cols: 80, rows: 24 } },
    viewportMeasuredRef: { current: true },
    terminalFrameRef: { current: null },
    pendingSelectionRef: { current: null },
    setCoveredStreamRevision: vi.fn(),
    setTerminalKeyboardMetrics: vi.fn(),
    setTerminalModes: vi.fn(),
    setSplitTerminalHandles: vi.fn(),
    scheduleDelayedAction: vi.fn(),
    showToast: vi.fn(),
    signalTerminalInventoryRecovery: vi.fn(),
    switchTab: vi.fn(),
    handleTerminalTap: vi.fn(),
    readMarkdownTab: vi.fn(),
    readFileTab: vi.fn(),
    notifyTerminalFrameHeight: vi.fn(),
    notifyTerminalFrameWidth: vi.fn()
  }).current
  refs.activeHandleRef.current = activeHandle
  refs.showNativeChatRef.current = showNativeChat
  refs.visibleTerminalHandlesRef.current = [activeHandle]

  const foundation = useMobileSessionTerminalSubscriptionFoundation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies the runtime subset read by useMobileSessionTerminalSubscriptionFoundation
    {
      ...refs,
      nativeChatInputLeaseReadyRef: lease.readyRef,
      clearNativeChatInputLease: lease.clear
    } as never
  )

  const subscription = useMobileSessionTerminalSubscription(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies the runtime subset read by useMobileSessionTerminalSubscription
    {
      ...refs,
      ...foundation,
      client,
      clientId: 'client-1',
      markNativeChatInputLeaseReady: lease.markReady
    } as never
  )

  const nativeChatStream = useMobileNativeChatTerminalStream({
    showNativeChat,
    activeHandle,
    activeTabType: 'terminal',
    leaseReady: lease.ready,
    streamRevision: 0,
    subscriptionsRef: refs.terminalUnsubsRef,
    subscribingRef: refs.subscribingHandlesRef,
    leaseOnlyRef: refs.leaseOnlyHandlesRef,
    webReadyRef: refs.webReadyHandlesRef,
    subscribe: subscription.subscribeToTerminal,
    unsubscribe: foundation.unsubscribeTerminal
  })

  useMobileSessionTerminalWebview(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies the runtime subset read by useMobileSessionTerminalWebview
    {
      ...refs,
      ...foundation,
      ...subscription,
      client,
      hostId: 'host-1',
      worktreeId: 'wt-1',
      activeHandle,
      terminals: [{ handle: activeHandle }],
      visibleTerminalHandles: [activeHandle],
      connState,
      terminalTextScale: 1,
      showNativeChat,
      activeSessionTab: null,
      nativeChatStream
    } as never
  )

  useEffect(() => {
    onSnapshot({
      lockReason: lease.lockReason,
      ready: lease.ready,
      subscribedHandles: [...refs.terminalUnsubsRef.current.keys()]
    })
  })
  return null
}

describe('useMobileSessionTerminalWebview client replacement', () => {
  it('clears stale lease-only subscriptions and resubscribes on the new client after reconnect', () => {
    const rpc1 = createMockRpcClient()
    const rpc2 = createMockRpcClient()
    let snap!: Snapshot

    act(() => {
      renderer = create(
        createElement(Harness, {
          client: rpc1.client,
          connState: 'connected',
          activeHandle: 'term-1',
          showNativeChat: true,
          onSnapshot: (s) => {
            snap = s
          }
        })
      )
    })

    expect(rpc1.subscribers).toHaveLength(1)
    act(() => {
      rpc1.subscribers[0].onData({ type: 'subscribed', streamId: 's1' })
    })
    expect(snap.lockReason).toBeNull()

    // Disconnect and drop old client instance
    act(() => {
      renderer!.update(
        createElement(Harness, {
          client: null,
          connState: 'disconnected',
          activeHandle: 'term-1',
          showNativeChat: true,
          onSnapshot: (s) => {
            snap = s
          }
        })
      )
    })
    expect(snap.lockReason).toBe('disconnected')
    expect(rpc1.subscribers[0].unsubscribed).toBe(true)
    expect(snap.subscribedHandles).toEqual([])

    // Reconnect with replacement client rpc2
    act(() => {
      renderer!.update(
        createElement(Harness, {
          client: rpc2.client,
          connState: 'connected',
          activeHandle: 'term-1',
          showNativeChat: true,
          onSnapshot: (s) => {
            snap = s
          }
        })
      )
    })

    expect(rpc2.subscribers).toHaveLength(1)
    act(() => {
      rpc2.subscribers[0].onData({ type: 'subscribed', streamId: 's2' })
    })
    expect(snap.lockReason).toBeNull()
    expect(snap.ready).toBe(true)
  })

  it('replaces subscriptions when client swaps directly without an intermediate null render', () => {
    const rpc1 = createMockRpcClient()
    const rpc2 = createMockRpcClient()
    let snap!: Snapshot

    act(() => {
      renderer = create(
        createElement(Harness, {
          client: rpc1.client,
          connState: 'connected',
          activeHandle: 'term-1',
          showNativeChat: true,
          onSnapshot: (s) => {
            snap = s
          }
        })
      )
    })
    act(() => {
      rpc1.subscribers[0].onData({ type: 'subscribed', streamId: 's1' })
    })
    expect(snap.lockReason).toBeNull()

    act(() => {
      renderer!.update(
        createElement(Harness, {
          client: rpc2.client,
          connState: 'connected',
          activeHandle: 'term-1',
          showNativeChat: true,
          onSnapshot: (s) => {
            snap = s
          }
        })
      )
    })

    expect(rpc1.subscribers[0].unsubscribed).toBe(true)
    expect(rpc2.subscribers).toHaveLength(1)
    act(() => {
      rpc2.subscribers[0].onData({ type: 'subscribed', streamId: 's2' })
    })
    expect(snap.lockReason).toBeNull()
    expect(snap.ready).toBe(true)
  })
})
