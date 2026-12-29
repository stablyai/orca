import { createElement, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import {
  publishPageDeviceStore,
  type PageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../test-support/mount-fixture'
import { encodeStoredChatTranscript } from './native-chat/transcript/persistence/mobile-native-chat-transcript-encode'
import {
  chatTranscriptStoreKey,
  storedTabChatTranscriptIdentity,
  type StoredChatTranscript
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { activeSessionTabOf, resolveActiveSessionTab } from './tabs/active-session-tab'
import type { MobileSessionTab, MobileSessionTabType } from './tabs/mobile-session-tabs'
import type { PendingSessionSelection } from './tabs/pending-session-selection'
import { useMobileSessionTabSwitching } from './tabs/use-mobile-session-tab-switching'
import { useNotificationPaneNavigation } from './tabs/use-notification-pane-navigation'
import { useMobileSessionStoredChatTab } from './use-mobile-session-stored-chat-tab'

type MockRoute = { pathname: string; params: Record<string, string> } | null
type RouteListener = (route: MockRoute) => void

type MockState = {
  urlParams: Record<string, string | string[] | undefined>
  shellParams: Record<string, string> | undefined
  ownsShellRequest: boolean
  clearedRouteParams: { param: string; value: string }[]
  setParamsCalls: Record<string, unknown>[]
  routeListeners: Set<RouteListener>
  client: {
    getShellSession: () => { route: { params: Record<string, string> } } | null
    onRouteUpdate: (listener: RouteListener) => () => void
    clearRouteParam: (param: string, value: string) => void
  }
}

const mockState = vi.hoisted((): MockState => {
  const state: MockState = {
    urlParams: {},
    shellParams: undefined,
    ownsShellRequest: true,
    clearedRouteParams: [],
    setParamsCalls: [],
    routeListeners: new Set<RouteListener>(),
    client: {
      getShellSession: () => null,
      onRouteUpdate: () => () => {},
      clearRouteParam: () => {}
    }
  }
  state.client = {
    getShellSession: () => (state.shellParams ? { route: { params: state.shellParams } } : null),
    onRouteUpdate: (listener) => {
      state.routeListeners.add(listener)
      return () => {
        state.routeListeners.delete(listener)
      }
    },
    clearRouteParam: (param, value) => {
      state.clearedRouteParams.push({ param, value })
    }
  }
  return state
})

function emitRouteUpdate(params: Record<string, string> | null): void {
  mockState.shellParams = params ?? undefined
  const route: MockRoute = params ? { pathname: '/session', params } : null
  for (const listener of mockState.routeListeners) {
    listener(route)
  }
}

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => mockState.urlParams,
  useNavigation: () => ({
    setParams: (params: Record<string, unknown>) => {
      mockState.setParamsCalls.push(params)
    }
  })
}))

vi.mock('../transport/connection/client-context.web', () => ({
  usePageBridgeClient: () => mockState.client
}))

vi.mock('./session-shell-request', () => ({
  useOwnsShellRequest: () => mockState.ownsShellRequest
}))

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const pendingReadReleases = new Set<() => void>()

function createMemoryStore() {
  const rows = new Map<string, string>()
  const gates = new Map<string, Promise<void>>()
  const deferKey = (key: string): { release: () => void } => {
    let resolveGate!: () => void
    const promise = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    gates.set(key, promise)
    const release = () => {
      if (gates.get(key) === promise) {
        gates.delete(key)
      }
      pendingReadReleases.delete(release)
      resolveGate()
    }
    pendingReadReleases.add(release)
    return { release }
  }
  const store: PageDeviceStore = {
    available: () => true,
    read: async (_table, keys) => {
      await Promise.all(
        keys
          .map((key) => gates.get(key))
          .filter((gate): gate is Promise<void> => gate !== undefined)
      )
      return {
        status: 'ok',
        values: keys.map((key) => rows.get(key) ?? null)
      }
    },
    write: async (_table, ops) => {
      for (const op of ops) {
        if (op.value === null) {
          rows.delete(op.key)
        } else {
          rows.set(op.key, op.value)
        }
      }
      return { written: true }
    }
  }
  return { rows, store, deferKey }
}

async function seedTranscript(
  rows: Map<string, string>,
  hostId: string,
  worktreeId: string,
  tab: MobileSessionTab,
  transcript: StoredChatTranscript
): Promise<string> {
  const identity = storedTabChatTranscriptIdentity(hostId, worktreeId, tab, true)
  if (!identity) {
    throw new Error(`Expected transcript identity for tab ${tab.id}`)
  }
  const encoded = await encodeStoredChatTranscript(transcript)
  if (!encoded) {
    throw new Error(`Failed to encode transcript for tab ${tab.id}`)
  }
  const key = chatTranscriptStoreKey(identity)
  rows.set(key, encoded)
  return key
}

function structuredTranscript(savedAt = 1_000): StoredChatTranscript {
  return {
    kind: 'structured',
    savedAt,
    journal: {
      epoch: 'epoch-1',
      cursor: { epoch: 'epoch-1', sequence: 1 },
      fence: 1,
      items: [],
      submissions: [],
      hasOlder: false
    }
  }
}

function terminalTranscript(savedAt = 1_000): StoredChatTranscript {
  return {
    kind: 'terminal',
    savedAt,
    messages: [],
    hasMore: false,
    beforeOffset: null
  }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

type HarnessHandle = {
  activeSessionTabId: string | null
  observedActiveTabIds: (string | null)[]
  selectedSessionTabIdRef: { current: string | null }
  activeSessionTabIdRef: { current: string | null }
  appliedSnapshotMarkerRef: { current: { epoch: string | null; version: number } }
  applyFirstLiveSnapshot: (tabs: MobileSessionTab[]) => string | null
  setTerminalsLoaded: (loaded: boolean) => void
  setConnState: (state: string) => void
  setSessionTabs: (tabs: MobileSessionTab[]) => void
  rpcRequests: ReturnType<typeof createFakeRpcClient>['requests']
}

let renderer: ReactTestRenderer | undefined

beforeEach(() => {
  mockState.urlParams = {}
  mockState.shellParams = undefined
  mockState.ownsShellRequest = true
  mockState.clearedRouteParams = []
  mockState.setParamsCalls = []
  mockState.routeListeners.clear()
})

afterEach(() => {
  for (const release of pendingReadReleases) {
    release()
  }
  act(() => renderer?.unmount())
  renderer = undefined
  publishPageDeviceStore(null)
})

function mountSessionHarness(args: {
  hostId: string
  worktreeId: string
  initialTabs: MobileSessionTab[]
  chatTabIds?: ReadonlySet<string>
  localReadable?: boolean
  initialHandle?: string | null
  subscribedHandles?: readonly string[]
}): () => HarnessHandle {
  const client = createFakeRpcClient()
  const chatTabIds = args.chatTabIds ?? new Set<string>()
  const observedActiveTabIds: (string | null)[] = []
  let handle!: HarnessHandle

  const Harness = (): null => {
    const [sessionTabs, setSessionTabs] = useState<MobileSessionTab[]>(args.initialTabs)
    const [activeSessionTabId, setActiveSessionTabId] = useState<string | null>(null)
    const [terminalsLoaded, setTerminalsLoaded] = useState(false)
    const [connState, setConnState] = useState('connecting')
    const activeSessionTabIdRef = useRef<string | null>(null)
    const activeSessionTabTypeRef = useRef<MobileSessionTabType | null>(null)
    const selectedSessionTabIdRef = useRef<string | null>(null)
    const appliedSnapshotMarkerRef = useRef<{ epoch: string | null; version: number }>({
      epoch: null,
      version: -1
    })
    const pendingSelectionRef = useRef<PendingSessionSelection | null>(null)
    const activeHandleRef = useRef<string | null>(args.initialHandle ?? null)
    const tabSwitchSeqRef = useRef(0)
    const terminalUnsubsRef = useRef(
      new Map<string, () => void>((args.subscribedHandles ?? []).map((h) => [h, () => {}]))
    )
    const subscribingHandlesRef = useRef(new Set<string>())
    const visibleTerminalHandlesRef = useRef<string[]>([])
    const awaitingInitialRouteOpenRef = useRef<boolean | string>(false)
    const switchSessionTabRef = useRef<((tab: MobileSessionTab) => void) | null>(null)
    const updateActiveSessionTabId = (
      next: string | null | ((prev: string | null) => string | null)
    ) => {
      const resolved = typeof next === 'function' ? next(activeSessionTabIdRef.current) : next
      observedActiveTabIds.push(resolved)
      activeSessionTabIdRef.current = resolved
      setActiveSessionTabId(resolved)
    }
    const updateActiveHandle = (next: string | null | ((prev: string | null) => string | null)) => {
      const resolved = typeof next === 'function' ? next(activeHandleRef.current) : next
      activeHandleRef.current = resolved
    }

    useMobileSessionStoredChatTab(
      mountFixture<Parameters<typeof useMobileSessionStoredChatTab>[0]>({
        route: { hostId: args.hostId, worktreeId: args.worktreeId },
        tabState: {
          sessionTabs,
          activeSessionTabId,
          activeSessionTabIdRef,
          selectedSessionTabIdRef,
          appliedSnapshotMarkerRef,
          setActiveSessionTabId: updateActiveSessionTabId
        },
        selection: { activeSessionTabTypeRef, pendingSelectionRef },
        nativeChat: {
          nativeChatTranscriptIsLocalReadable: args.localReadable ?? true,
          nativeChatController: {
            sessionViewReady: true,
            isTabChatView: (tabId) => chatTabIds.has(tabId)
          }
        }
      })
    )

    const { switchSessionTab } = useMobileSessionTabSwitching(
      mountFixture<Parameters<typeof useMobileSessionTabSwitching>[0]>({
        route: { worktreeId: args.worktreeId },
        connection: { client },
        tabState: {
          sessionTabs,
          activeSessionTabId,
          activeSessionTabIdRef,
          selectedSessionTabIdRef,
          tabSwitchSeqRef,
          setActiveHandle: updateActiveHandle,
          setActiveSessionTabId: updateActiveSessionTabId
        },
        panes: { setSplitTerminalHandles: () => {}, visibleTerminalHandlesRef },
        documents: { markdownDocs: new Map(), fileDocs: new Map() },
        tabApplication: { orphanedMarkdownTabIdsRef: { current: new Set() } },
        streams: {
          terminalUnsubsRef,
          subscribingHandlesRef,
          terminalDiagnosticsRef: { current: { tabSwitch: () => {} } }
        },
        selection: {
          activeHandleRef,
          pendingBrowserFocusPageIdRef: { current: null },
          linkTabRef: { current: { pageId: null, onShow: null } },
          activeSessionTabTypeRef,
          pendingSelectionRef,
          switchSessionTabRef
        },
        tabReconciliation: { fetchSessionTabs: () => Promise.resolve() },
        subscriptions: { awaitingInitialRouteOpenRef, unsubscribeTerminal: () => {} },
        terminalSubscriber: { subscribeToTerminal: () => true },
        documentReaders: {
          readMarkdownTab: () => Promise.resolve(),
          readFileTab: () => Promise.resolve()
        },
        feedback: { showToast: () => {} }
      })
    )

    useNotificationPaneNavigation({
      sessionTabs,
      terminalsLoaded,
      connState,
      switchSessionTab,
      worktreeId: args.worktreeId,
      awaitingInitialRouteOpenRef
    })

    handle = {
      activeSessionTabId,
      observedActiveTabIds,
      selectedSessionTabIdRef,
      activeSessionTabIdRef,
      appliedSnapshotMarkerRef,
      applyFirstLiveSnapshot: (tabs) => {
        appliedSnapshotMarkerRef.current = { epoch: 'live-1', version: 1 }
        const resolved = resolveActiveSessionTab(tabs, {
          pendingActiveSessionTabId: null,
          selectedSessionTabId: selectedSessionTabIdRef.current
        })
        const nextId = resolved.activeTab?.id ?? activeSessionTabOf(tabs)?.id ?? null
        selectedSessionTabIdRef.current = nextId
        activeSessionTabIdRef.current = nextId
        setSessionTabs(tabs)
        setActiveSessionTabId(nextId)
        setTerminalsLoaded(true)
        return nextId
      },
      setTerminalsLoaded,
      setConnState,
      setSessionTabs,
      rpcRequests: client.requests
    }
    return null
  }

  act(() => {
    renderer = create(createElement(Harness))
  })
  return () => handle
}

function agentTab(id: string, sessionId: string, isActive = false, title = id): MobileSessionTab {
  return { type: 'agent-session', id, sessionId, agent: 'claude', title, isActive }
}

describe('useMobileSessionStoredChatTab notification pane restore', () => {
  it('opens a cached inactive agent-session tab before terminalsLoaded/connected and holds it across live reconciliation', async () => {
    const { rows, store } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-1', 'session-a-1', true, 'A')
    const tabB = agentTab('tab-b-1', 'session-b-1', false, 'B')
    await seedTranscript(rows, 'h-case1', 'w-case1', tabB, structuredTranscript())
    const paneKey = chatPaneKey('session-b-1')
    mockState.shellParams = { paneKey }

    const get = mountSessionHarness({
      hostId: 'h-case1',
      worktreeId: 'w-case1',
      initialTabs: [tabA, tabB]
    })
    await act(flushAsync)

    expect(get().activeSessionTabId).toBe('tab-b-1')
    expect(get().selectedSessionTabIdRef.current).toBe('tab-b-1')

    // First live snapshot still marks tabA active; held selectedSessionTabId keeps tabB shown with no flicker.
    let resolvedId: string | null = null
    act(() => {
      resolvedId = get().applyFirstLiveSnapshot([tabA, tabB])
      get().setConnState('connected')
    })
    await act(flushAsync)

    expect(resolvedId).toBe('tab-b-1')
    expect(get().activeSessionTabId).toBe('tab-b-1')
    const activateCalls = get().rpcRequests.filter((req) => req.method === 'session.tabs.activate')
    expect(activateCalls).toHaveLength(1)
    expect(activateCalls[0]?.args[1]).toMatchObject({ tabId: 'tab-b-1' })
    activateCalls[0]?.resolve(rpcSuccess('1', { ok: true }))
    expect(mockState.clearedRouteParams).toContainEqual({ param: 'paneKey', value: paneKey })
  })

  it('keeps activeSessionTabId null for an unknown paneKey even when the active tab is cached', async () => {
    const { rows, store } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-2', 'session-a-2', true, 'A')
    await seedTranscript(rows, 'h-case2', 'w-case2', tabA, structuredTranscript())
    mockState.shellParams = { paneKey: chatPaneKey('session-missing-2') }

    const get = mountSessionHarness({
      hostId: 'h-case2',
      worktreeId: 'w-case2',
      initialTabs: [tabA]
    })
    await act(flushAsync)

    expect(get().activeSessionTabId).toBeNull()
    expect(get().selectedSessionTabIdRef.current).toBeNull()
  })

  it('activates a cached inactive terminal chat tab once live tabs arrive even if its PTY is already subscribed', async () => {
    const { rows, store } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-3', 'session-a-3', true, 'A')
    const termLeafB = '00000000-0000-4000-8000-000000000013'
    const termB: MobileSessionTab = {
      type: 'terminal',
      id: 'term-b-3',
      parentTabId: 'term-b-3',
      leafId: termLeafB,
      terminal: 'pty-b-3',
      title: 'Claude term',
      isActive: false,
      launchAgent: 'claude',
      nativeChatIdentity: {
        terminal: 'pty-b-3',
        agent: 'claude',
        sessionId: 'term-session-b-3',
        transcriptPath: '/tmp/claude-b-3.jsonl'
      }
    }
    await seedTranscript(rows, 'h-case3', 'w-case3', termB, terminalTranscript())
    mockState.shellParams = { paneKey: `term-b-3:${termLeafB}` }

    const get = mountSessionHarness({
      hostId: 'h-case3',
      worktreeId: 'w-case3',
      initialTabs: [tabA, termB],
      chatTabIds: new Set(['term-b-3']),
      initialHandle: 'pty-b-3',
      subscribedHandles: ['pty-b-3']
    })
    await act(flushAsync)

    expect(get().activeSessionTabId).toBe('term-b-3')

    act(() => {
      get().applyFirstLiveSnapshot([tabA, termB])
      get().setConnState('connected')
    })
    await act(flushAsync)

    const activateCalls = get().rpcRequests.filter((req) => req.method === 'session.tabs.activate')
    expect(activateCalls).toHaveLength(1)
    expect(activateCalls[0]?.args[1]).toMatchObject({ tabId: 'term-b-3' })
  })

  it('refuses non-chat terminal tabs, bot group member sessions, and mismatched host/worktree scopes', async () => {
    const { rows, store } = createMemoryStore()
    publishPageDeviceStore(store)
    const plainLeaf = '00000000-0000-4000-8000-000000000014'
    const termNonChat: MobileSessionTab = {
      type: 'terminal',
      id: 'term-plain-4',
      parentTabId: 'term-plain-4',
      leafId: plainLeaf,
      terminal: 'pty-plain-4',
      title: 'zsh',
      isActive: false,
      launchAgent: 'claude',
      nativeChatIdentity: {
        terminal: 'pty-plain-4',
        agent: 'claude',
        sessionId: 'term-plain-session-4',
        transcriptPath: '/tmp/claude-4.jsonl'
      }
    }
    await seedTranscript(rows, 'h-case4', 'w-case4', termNonChat, terminalTranscript())
    mockState.shellParams = { paneKey: `term-plain-4:${plainLeaf}` }

    const plainGet = mountSessionHarness({
      hostId: 'h-case4',
      worktreeId: 'w-case4',
      initialTabs: [termNonChat],
      chatTabIds: new Set()
    })
    await act(flushAsync)
    expect(plainGet().activeSessionTabId).toBeNull()
    act(() => renderer?.unmount())
    renderer = undefined

    const groupMember = agentTab('group-4', 'bot-group-member-4', false, 'Group member')
    await seedTranscript(rows, 'h-case4', 'w-case4', groupMember, structuredTranscript())
    mockState.shellParams = { paneKey: chatPaneKey('bot-group-member-4') }

    const groupGet = mountSessionHarness({
      hostId: 'h-case4',
      worktreeId: 'w-case4',
      initialTabs: [groupMember]
    })
    await act(flushAsync)
    expect(groupGet().activeSessionTabId).toBeNull()
    act(() => renderer?.unmount())
    renderer = undefined

    const scopedTab = agentTab('scoped-4', 'session-scoped-4', false, 'Scoped')
    await seedTranscript(rows, 'h-origin-4', 'w-origin-4', scopedTab, structuredTranscript())
    mockState.shellParams = { paneKey: chatPaneKey('session-scoped-4') }

    const otherHostGet = mountSessionHarness({
      hostId: 'h-other-4',
      worktreeId: 'w-origin-4',
      initialTabs: [scopedTab]
    })
    await act(flushAsync)
    expect(otherHostGet().activeSessionTabId).toBeNull()
    act(() => renderer?.unmount())
    renderer = undefined

    const otherWorktreeGet = mountSessionHarness({
      hostId: 'h-origin-4',
      worktreeId: 'w-other-4',
      initialTabs: [scopedTab]
    })
    await act(flushAsync)
    expect(otherWorktreeGet().activeSessionTabId).toBeNull()
  })

  it('ignores pending B and clears restored B when superseded by an uncached request C before terminalsLoaded', async () => {
    const { rows, store, deferKey } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-5', 'session-a-5', true, 'A')
    const tabB = agentTab('tab-b-5', 'session-b-5', false, 'B')
    const tabC = agentTab('tab-c-5', 'session-missing-5', false, 'C')
    const keyB = await seedTranscript(rows, 'h-case5', 'w-case5', tabB, structuredTranscript())
    const gateB = deferKey(keyB)
    mockState.shellParams = { paneKey: chatPaneKey('session-b-5'), paneIntent: 'intent-b-5' }

    const get = mountSessionHarness({
      hostId: 'h-case5',
      worktreeId: 'w-case5',
      initialTabs: [tabA, tabB]
    })
    await act(async () => {
      emitRouteUpdate({ paneKey: chatPaneKey('session-missing-5'), paneIntent: 'intent-c-5' })
      gateB.release()
      await flushAsync()
    })

    expect(get().activeSessionTabId).toBeNull()
    expect(get().selectedSessionTabIdRef.current).toBeNull()
    expect(get().observedActiveTabIds).not.toContain('tab-b-5')

    act(() => {
      get().applyFirstLiveSnapshot([tabA, tabB, tabC])
      get().setConnState('connected')
    })
    await act(flushAsync)

    const activateCalls = get().rpcRequests.filter((req) => req.method === 'session.tabs.activate')
    expect(activateCalls).toHaveLength(1)
    expect(activateCalls[0]?.args[1]).toMatchObject({ tabId: 'tab-c-5' })

    act(() => renderer?.unmount())
    renderer = undefined

    const tabAB = agentTab('tab-a-5b', 'session-a-5b', true, 'A')
    const tabBB = agentTab('tab-b-5b', 'session-b-5b', false, 'B')
    await seedTranscript(rows, 'h-case5b', 'w-case5b', tabBB, structuredTranscript())
    mockState.shellParams = { paneKey: chatPaneKey('session-b-5b'), paneIntent: 'intent-b-5b' }

    const getRestored = mountSessionHarness({
      hostId: 'h-case5b',
      worktreeId: 'w-case5b',
      initialTabs: [tabAB, tabBB]
    })
    await act(flushAsync)
    expect(getRestored().activeSessionTabId).toBe('tab-b-5b')
    expect(getRestored().selectedSessionTabIdRef.current).toBe('tab-b-5b')

    await act(async () => {
      emitRouteUpdate({ paneKey: chatPaneKey('session-missing-5b'), paneIntent: 'intent-c-5b' })
      await flushAsync()
    })

    expect(getRestored().activeSessionTabId).toBeNull()
    expect(getRestored().selectedSessionTabIdRef.current).toBeNull()
  })

  it('switches to cached C and ignores late B completion when C supersedes pending B', async () => {
    const { rows, store, deferKey } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-6', 'session-a-6', true, 'A')
    const tabB = agentTab('tab-b-6', 'session-b-6', false, 'B')
    const tabC = agentTab('tab-c-6', 'session-c-6', false, 'C')
    const keyB = await seedTranscript(rows, 'h-case6', 'w-case6', tabB, structuredTranscript())
    await seedTranscript(rows, 'h-case6', 'w-case6', tabC, structuredTranscript())
    const gateB = deferKey(keyB)
    mockState.shellParams = { paneKey: chatPaneKey('session-b-6'), paneIntent: 'intent-b-6' }

    const get = mountSessionHarness({
      hostId: 'h-case6',
      worktreeId: 'w-case6',
      initialTabs: [tabA, tabB, tabC]
    })
    await act(async () => {
      emitRouteUpdate({ paneKey: chatPaneKey('session-c-6'), paneIntent: 'intent-c-6' })
      await flushAsync()
    })
    expect(get().activeSessionTabId).toBe('tab-c-6')
    expect(get().selectedSessionTabIdRef.current).toBe('tab-c-6')

    await act(async () => {
      gateB.release()
      await flushAsync()
    })

    expect(get().activeSessionTabId).toBe('tab-c-6')
    expect(get().selectedSessionTabIdRef.current).toBe('tab-c-6')
    expect(get().observedActiveTabIds).not.toContain('tab-b-6')

    let resolvedId: string | null = null
    act(() => {
      resolvedId = get().applyFirstLiveSnapshot([tabA, tabB, tabC])
      get().setConnState('connected')
    })
    await act(flushAsync)

    expect(resolvedId).toBe('tab-c-6')
    expect(get().activeSessionTabId).toBe('tab-c-6')
    const activateCalls = get().rpcRequests.filter((req) => req.method === 'session.tabs.activate')
    expect(activateCalls).toHaveLength(1)
    expect(activateCalls[0]?.args[1]).toMatchObject({ tabId: 'tab-c-6' })
  })

  it('does not cancel pending B on a route-clear echo carrying the same paneIntent', async () => {
    const { rows, store, deferKey } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-7', 'session-a-7', true, 'A')
    const tabB = agentTab('tab-b-7', 'session-b-7', false, 'B')
    const keyB = await seedTranscript(rows, 'h-case7', 'w-case7', tabB, structuredTranscript())
    const gateB = deferKey(keyB)
    mockState.shellParams = { paneKey: chatPaneKey('session-b-7'), paneIntent: 'intent-b-7' }

    const get = mountSessionHarness({
      hostId: 'h-case7',
      worktreeId: 'w-case7',
      initialTabs: [tabA, tabB]
    })
    await act(async () => {
      emitRouteUpdate({ paneKey: '', paneIntent: 'intent-b-7' })
      gateB.release()
      await flushAsync()
    })

    expect(get().activeSessionTabId).toBe('tab-b-7')
    expect(get().selectedSessionTabIdRef.current).toBe('tab-b-7')
  })

  it('cancels restored or pending B on a superseding no-pane intent without falling back to active tab A', async () => {
    const { rows, store, deferKey } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-8', 'session-a-8', true, 'A')
    const tabB = agentTab('tab-b-8', 'session-b-8', false, 'B')
    await seedTranscript(rows, 'h-case8', 'w-case8', tabA, structuredTranscript())
    await seedTranscript(rows, 'h-case8', 'w-case8', tabB, structuredTranscript())
    mockState.shellParams = { paneKey: chatPaneKey('session-b-8'), paneIntent: 'intent-b-8' }

    const getRestored = mountSessionHarness({
      hostId: 'h-case8',
      worktreeId: 'w-case8',
      initialTabs: [tabA, tabB]
    })
    await act(flushAsync)
    expect(getRestored().activeSessionTabId).toBe('tab-b-8')
    expect(getRestored().selectedSessionTabIdRef.current).toBe('tab-b-8')

    await act(async () => {
      emitRouteUpdate({ paneIntent: 'intent-clear-8' })
      await flushAsync()
    })

    expect(getRestored().activeSessionTabId).toBeNull()
    expect(getRestored().selectedSessionTabIdRef.current).toBeNull()
    expect(getRestored().observedActiveTabIds).not.toContain('tab-a-8')

    act(() => renderer?.unmount())
    renderer = undefined

    const tabAB = agentTab('tab-a-8b', 'session-a-8b', true, 'A')
    const tabBB = agentTab('tab-b-8b', 'session-b-8b', false, 'B')
    await seedTranscript(rows, 'h-case8b', 'w-case8b', tabAB, structuredTranscript())
    const keyBB = await seedTranscript(rows, 'h-case8b', 'w-case8b', tabBB, structuredTranscript())
    const gateBB = deferKey(keyBB)
    mockState.shellParams = { paneKey: chatPaneKey('session-b-8b'), paneIntent: 'intent-b-8b' }

    const getPending = mountSessionHarness({
      hostId: 'h-case8b',
      worktreeId: 'w-case8b',
      initialTabs: [tabAB, tabBB]
    })
    await act(async () => {
      emitRouteUpdate({ paneIntent: 'intent-clear-8b' })
      gateBB.release()
      await flushAsync()
    })

    expect(getPending().activeSessionTabId).toBeNull()
    expect(getPending().selectedSessionTabIdRef.current).toBeNull()
    expect(getPending().observedActiveTabIds).not.toContain('tab-a-8b')
    expect(getPending().observedActiveTabIds).not.toContain('tab-b-8b')
  })

  it('cancels initial explicit no-pane intent while preserving active-tab restore with no request', async () => {
    const { rows, store } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA = agentTab('tab-a-9', 'session-a-9', true, 'A')
    await seedTranscript(rows, 'h-case9', 'w-case9', tabA, structuredTranscript())
    mockState.shellParams = { paneIntent: 'intent-empty-9' }

    const getEmpty = mountSessionHarness({
      hostId: 'h-case9',
      worktreeId: 'w-case9',
      initialTabs: [tabA]
    })
    await act(flushAsync)

    expect(getEmpty().activeSessionTabId).toBeNull()
    expect(getEmpty().selectedSessionTabIdRef.current).toBeNull()

    act(() => renderer?.unmount())
    renderer = undefined

    const tabAB = agentTab('tab-a-9b', 'session-a-9b', true, 'A')
    await seedTranscript(rows, 'h-case9b', 'w-case9b', tabAB, structuredTranscript())
    mockState.shellParams = undefined
    mockState.urlParams = {}

    const getOrdinary = mountSessionHarness({
      hostId: 'h-case9b',
      worktreeId: 'w-case9b',
      initialTabs: [tabAB]
    })
    await act(flushAsync)

    expect(getOrdinary().activeSessionTabId).toBe('tab-a-9b')
    expect(getOrdinary().selectedSessionTabIdRef.current).toBeNull()
  })
})
