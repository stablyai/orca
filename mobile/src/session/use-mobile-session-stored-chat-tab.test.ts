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

const mockState = vi.hoisted(
  (): {
    urlParams: Record<string, string | string[] | undefined>
    shellParams: Record<string, string> | undefined
    ownsShellRequest: boolean
    clearedRouteParams: { param: string; value: string }[]
    setParamsCalls: Record<string, unknown>[]
  } => ({
    urlParams: {},
    shellParams: undefined,
    ownsShellRequest: true,
    clearedRouteParams: [],
    setParamsCalls: []
  })
)

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => mockState.urlParams,
  useNavigation: () => ({
    setParams: (params: Record<string, unknown>) => {
      mockState.setParamsCalls.push(params)
    }
  })
}))

vi.mock('../transport/connection/client-context.web', () => ({
  usePageBridgeClient: () => ({
    getShellSession: () =>
      mockState.shellParams ? { route: { params: mockState.shellParams } } : null,
    onRouteUpdate: () => () => {},
    clearRouteParam: (param: string, value: string) => {
      mockState.clearedRouteParams.push({ param, value })
    }
  })
}))

vi.mock('./session-shell-request', () => ({
  useOwnsShellRequest: () => mockState.ownsShellRequest
}))

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

function createMemoryStore() {
  const rows = new Map<string, string>()
  const store: PageDeviceStore = {
    available: () => true,
    read: async (_table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }),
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
  return { rows, store }
}

async function seedTranscript(
  rows: Map<string, string>,
  hostId: string,
  worktreeId: string,
  tab: MobileSessionTab,
  transcript: StoredChatTranscript
): Promise<void> {
  const identity = storedTabChatTranscriptIdentity(hostId, worktreeId, tab, true)
  if (!identity) {
    throw new Error(`Expected transcript identity for tab ${tab.id}`)
  }
  const encoded = await encodeStoredChatTranscript(transcript)
  if (!encoded) {
    throw new Error(`Failed to encode transcript for tab ${tab.id}`)
  }
  rows.set(chatTranscriptStoreKey(identity), encoded)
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
})

afterEach(() => {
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

describe('useMobileSessionStoredChatTab notification pane restore', () => {
  it('opens a cached inactive agent-session tab before terminalsLoaded/connected and holds it across live reconciliation', async () => {
    const { rows, store } = createMemoryStore()
    publishPageDeviceStore(store)
    const tabA: MobileSessionTab = {
      type: 'agent-session',
      id: 'tab-a-1',
      sessionId: 'session-a-1',
      agent: 'claude',
      title: 'A',
      isActive: true
    }
    const tabB: MobileSessionTab = {
      type: 'agent-session',
      id: 'tab-b-1',
      sessionId: 'session-b-1',
      agent: 'claude',
      title: 'B',
      isActive: false
    }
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
    const tabA: MobileSessionTab = {
      type: 'agent-session',
      id: 'tab-a-2',
      sessionId: 'session-a-2',
      agent: 'claude',
      title: 'A',
      isActive: true
    }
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
    const tabA: MobileSessionTab = {
      type: 'agent-session',
      id: 'tab-a-3',
      sessionId: 'session-a-3',
      agent: 'claude',
      title: 'A',
      isActive: true
    }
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

    const groupMember: MobileSessionTab = {
      type: 'agent-session',
      id: 'group-4',
      sessionId: 'bot-group-member-4',
      agent: 'claude',
      title: 'Group member',
      isActive: false
    }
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

    const scopedTab: MobileSessionTab = {
      type: 'agent-session',
      id: 'scoped-4',
      sessionId: 'session-scoped-4',
      agent: 'claude',
      title: 'Scoped',
      isActive: false
    }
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
})
