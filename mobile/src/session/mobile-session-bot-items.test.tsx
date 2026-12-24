import { createElement, useContext, useEffect, useRef, useState, type ContextType } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH } from '../../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import { makeTestBotItem } from '../../../src/shared/bots/bot-item.test-fixture'
import {
  createFakeRpcClient,
  type SentRequest
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { HostStatusGatesContext } from '../components/host-connection/host-protocol-gates-context'
import type { HostStatusGates } from '../transport/connection/host-status-gates'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import {
  botItemsPageKey,
  useBotItemsPageHost,
  usePublishBotItemsPage,
  type BotItemsPageHost
} from '../bots/items/bot-items-page-host'
import { PhoneConnectTripContext } from '../bots/connectors/use-phone-connect-trip'
import { MobileSessionBotItemsHost } from './MobileSessionBotItemsHost'
import { useMobileSessionBot } from './use-mobile-session-bot'
import { makeBotScope, makeClient, makeRouteBot } from './mobile-session-bot.test-fixture'
import type { MobileSessionController } from './use-mobile-session-controller'
import type { MobileSessionPanelRouteActionsModel } from './use-mobile-session-panel-route-actions'
import type {
  MobileBrowserTab,
  MobileSessionTab,
  SessionTabsResult
} from './tabs/mobile-session-tabs'
import type { AppliedSnapshotMarker } from './tabs/session-tab-snapshot-gate'
import { useMobileSessionTabApplication } from './tabs/use-mobile-session-tab-application'

type TripsCtx = ContextType<typeof PhoneConnectTripContext>

let mockRouteRequest: { value: string } | null = null
let mockRouteBot: ReturnType<typeof makeRouteBot> | null = null
let mockItemsCap = true
let capturedTrips: TripsCtx = null
const mockSignInSheetProps: { tab: MobileBrowserTab | null }[] = []

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

vi.mock('../transport/connection/client-context', () => ({
  useRpcClientContext: () => ({ getAllClients: () => [] })
}))

vi.mock('../platform/haptics/haptics', () => ({
  triggerError: vi.fn()
}))

vi.mock('../bots/avatars/MobileBotAvatar', () => ({
  MobileBotAvatar: () => null
}))

vi.mock('../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: () => null
}))

vi.mock('./use-session-route-request', () => ({
  useSessionRouteRequest: (param: string) => (param === 'paneKey' ? mockRouteRequest : null)
}))

vi.mock('../bots/panel/use-route-bot', () => ({
  useRouteBot: () => mockRouteBot
}))

vi.mock('../worktree/execution-hosts/use-workspace-client', () => ({
  useRouteCapability: () => mockItemsCap
}))

vi.mock('../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'update' })
}))

vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? _key
}))

vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined,
  workspaceRouteHref: (href: string) => href
}))

vi.mock('../navigation/workspace-route-handoff', () => ({
  useWorkspaceRouteHandoff: () => ({ push: vi.fn(), replace: vi.fn() })
}))

vi.mock('../navigation/route-handoff', () => ({
  useRouteHandoff: () => ({ push: vi.fn(), replace: vi.fn() })
}))

vi.mock('./use-open-mobile-session', () => ({
  useOpenMobileSession: () => vi.fn()
}))

vi.mock('../automations/use-open-mobile-automations', () => ({
  useOpenMobileAutomations: () => vi.fn()
}))

vi.mock('../dictation/use-mobile-dictation-live', () => ({
  useMobileDictationLive: () => STABLE_DICTATION_LIVE
}))

vi.mock('../bots/panel/MobileBotPanel', () => ({
  MobileBotPanel: () => {
    capturedTrips = useContext(PhoneConnectTripContext)
    return null
  }
}))

vi.mock('../bots/connectors/MobileConnectSignInSheet', () => ({
  MobileConnectSignInSheet: (props: { tab: MobileBrowserTab | null }) => {
    mockSignInSheetProps.push({ tab: props.tab })
    return null
  }
}))

const STABLE_DICTATION_LIVE = {
  meter: 0,
  engine: 'host' as const,
  computerName: 'Mac',
  cancel: () => {},
  failureReason: null,
  retry: () => {}
}

function makeBrowserTab(browserPageId: string, url: string): MobileBrowserTab {
  return {
    type: 'browser',
    id: `tab-${browserPageId}`,
    title: 'Sign in',
    browserWorkspaceId: 'bws-1',
    browserPageId,
    url,
    loading: false,
    loadError: null,
    canGoBack: false,
    canGoForward: false,
    isActive: true
  }
}

function makeHostController(overrides: {
  routeBot: ReturnType<typeof makeRouteBot>
  client: RpcClient | null
  sessionTabs: MobileSessionTab[]
  sessionTabsRef: { current: MobileSessionTab[] }
  activeSessionTabId?: string | null
  browserScreencastSupported?: boolean
  handleCreateBrowserRef?: { current: ((url: string) => void) | undefined }
  handleDictationToggle?: ReturnType<typeof vi.fn>
  handleDictationPressIn?: ReturnType<typeof vi.fn>
  handleDictationPressOut?: ReturnType<typeof vi.fn>
}): MobileSessionController {
  const controller = {
    routeBot: overrides.routeBot,
    client: overrides.client,
    showToast: vi.fn(),
    nativeChatController: { showNativeChat: true, setChatComposerText: vi.fn() },
    hostId: 'host-1',
    worktreeId: 'wt-1',
    worktreePath: '/repo',
    hostName: 'Mac',
    sessionTabs: overrides.sessionTabs,
    sessionTabsRef: overrides.sessionTabsRef,
    activeSessionTabId: overrides.activeSessionTabId ?? null,
    switchSessionTab: vi.fn(),
    openNativeSession: vi.fn(),
    itemsOnPhone: true,
    connState: 'connected',
    presentedConnState: 'connected',
    isFloatingWorkspaceRoute: false,
    browserScreencastSupported: overrides.browserScreencastSupported ?? true,
    browserHostSupport: null,
    handleCreateBrowserRef: overrides.handleCreateBrowserRef ?? { current: undefined },
    // Blurred session: fetchSessionTabs is a no-op because reconciliationActive is false.
    fetchSessionTabs: vi.fn(async () => {}),
    getAuthoritativeBrowserSnapshot: () => null,
    subscribeAuthoritativeBrowserSnapshot: () => () => {},
    openBotPanel: vi.fn(),
    dictation: { isStarting: false, isRecording: false, isProcessing: false },
    cancelDictation: vi.fn(),
    dictationEnabled: false,
    dictationMode: 'toggle',
    handleDictationToggle: overrides.handleDictationToggle ?? vi.fn(),
    handleDictationPressIn: overrides.handleDictationPressIn ?? vi.fn(),
    handleDictationPressOut: overrides.handleDictationPressOut ?? vi.fn(),
    chatDictationPreview: null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies every property read by MobileSessionBotItemsHost.
  return controller as unknown as MobileSessionController
}

const mounted: ReactTestRenderer[] = []

function mount(element: ReturnType<typeof createElement>): ReactTestRenderer {
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(element)
  })
  mounted.push(renderer)
  return renderer
}

function PublishedPageHost({ hostId, worktreeId }: { hostId: string; worktreeId: string }) {
  const host = useBotItemsPageHost(botItemsPageKey(hostId, worktreeId))
  if (!host) {
    return null
  }
  return host({ open: { tab: 'items' }, close: () => {}, docked: false, shown: true })
}

afterEach(() => {
  while (mounted.length > 0) {
    const renderer = mounted.pop()!
    act(() => renderer.unmount())
  }
  mockRouteRequest = null
  mockRouteBot = null
  mockItemsCap = true
  capturedTrips = null
  mockSignInSheetProps.length = 0
})

describe('useMobileSessionBot cold intent & workspace reset (STA-21488 & STA-21491)', () => {
  it('opens Items when paneKey=bot-items arrives before routeBot/host settles (STA-21488)', () => {
    const handlePanelTap = vi.fn()
    mockRouteRequest = { value: 'bot-items' }
    mockRouteBot = null
    const baseScope = makeBotScope({ worktreeId: 'wt-1', handlePanelTap })

    function SessionHarness({
      scope,
      publishedHost
    }: {
      scope: MobileSessionPanelRouteActionsModel
      publishedHost: BotItemsPageHost | null
    }) {
      useMobileSessionBot(scope)
      usePublishBotItemsPage(botItemsPageKey(scope.hostId ?? '', scope.worktreeId), publishedHost)
      return null
    }

    const r = mount(createElement(SessionHarness, { scope: baseScope, publishedHost: null }))
    expect(handlePanelTap).not.toHaveBeenCalled()

    // Bot settles and host publishes its page.
    mockRouteBot = makeRouteBot()
    act(() => {
      r.update(
        createElement(SessionHarness, { scope: { ...baseScope }, publishedHost: () => null })
      )
    })
    expect(handlePanelTap).toHaveBeenCalledWith(
      'items',
      expect.objectContaining({ at: expect.any(String), restored: '1' })
    )
  })

  it('resets waiting.current when workspace identity changes before host publishes (STA-21491)', () => {
    const handlePanelTap = vi.fn()
    mockRouteBot = makeRouteBot()
    let openBotPanel!: ReturnType<typeof useMobileSessionBot>['openBotPanel']

    function Harness({ worktreeId, publish }: { worktreeId: string; publish: boolean }) {
      const bot = useMobileSessionBot(makeBotScope({ worktreeId, handlePanelTap }))
      openBotPanel = bot.openBotPanel
      usePublishBotItemsPage(botItemsPageKey('host-1', worktreeId), publish ? () => null : null)
      return null
    }

    const r = mount(createElement(Harness, { worktreeId: 'wt-A', publish: false }))
    act(() => {
      openBotPanel({ item: 'item-from-A' })
    })
    expect(handlePanelTap).not.toHaveBeenCalled()

    // Switch to wt-B and publish wt-B; wt-A's queued open must NOT fire on wt-B.
    act(() => {
      r.update(createElement(Harness, { worktreeId: 'wt-B', publish: true }))
    })
    expect(handlePanelTap).not.toHaveBeenCalled()
  })

  it("drops an item link's reply that lands after leaving the chat or a newer tap", async () => {
    const handlePanelTap = vi.fn()
    const client = createFakeRpcClient()
    let surface = 0
    mockRouteBot = makeRouteBot()
    const scope = makeBotScope({
      worktreeId: 'wt-1',
      handlePanelTap,
      client,
      getSendCompletionGeneration: () => surface
    })
    let openItemNumber: ReturnType<typeof useMobileSessionBot>['openItemNumber'] = null
    function Harness() {
      openItemNumber = useMobileSessionBot(scope).openItemNumber
      usePublishBotItemsPage(botItemsPageKey('host-1', 'wt-1'), () => null)
      return null
    }
    mount(createElement(Harness))
    const tap = async (number: number): Promise<SentRequest> => {
      await act(async () => {
        void openItemNumber?.(number)
        await Promise.resolve()
      })
      return client.requests.at(-1)!
    }
    const reply = (request: SentRequest, number: number) =>
      act(async () => {
        const item = makeTestBotItem(number, { owner: { botId: 'bot-1', name: 'Helper' } })
        request.resolve({ id: '1', ok: true, result: { item, events: [] } })
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

    const left = await tap(6)
    surface += 1
    await reply(left, 6)
    const superseded = await tap(6)
    const newer = await tap(8)
    await reply(superseded, 6)
    expect(handlePanelTap).not.toHaveBeenCalled()
    expect(scope.showToast).not.toHaveBeenCalled()
    await reply(newer, 8)
    expect(handlePanelTap).toHaveBeenCalledTimes(1)
  })
})

describe('MobileSessionBotItemsHost showSignIn & memoization (STA-21490 & STA-21491)', () => {
  it('does not open a duplicate browser tab when showSignIn runs while parent session stream is blurred (STA-21490)', async () => {
    const createBrowser = vi.fn()
    const liveTab = makeBrowserTab('page-42', 'https://linear.app/oauth')
    const client = makeClient(async (method): Promise<RpcResponse> => {
      if (method === 'bots.connect.start') {
        return {
          id: '1',
          ok: true,
          result: {
            ok: true,
            value: { tripId: 'trip-1', authorizeUrl: 'https://linear.app/oauth' }
          }
        }
      }
      if (method === 'browser.tabCreate') {
        return { id: '2', ok: true, result: { browserPageId: 'page-42' } }
      }
      if (method === 'bots.connect.wait') {
        return await new Promise<RpcResponse>(() => {})
      }
      if (method === 'session.tabs.list') {
        return {
          id: '3',
          ok: true,
          result: { worktree: 'id:wt-1', snapshotVersion: 2, tabs: [liveTab] }
        }
      }
      return { id: 'x', ok: true, result: {} }
    })

    const initialTabs: MobileSessionTab[] = []
    const controller = makeHostController({
      routeBot: makeRouteBot(),
      client,
      sessionTabs: initialTabs,
      sessionTabsRef: { current: initialTabs },
      handleCreateBrowserRef: { current: createBrowser }
    })

    mount(createElement(MobileSessionBotItemsHost, { controller }))
    mount(createElement(PublishedPageHost, { hostId: 'host-1', worktreeId: 'wt-1' }))
    expect(capturedTrips).not.toBeNull()

    await act(async () => {
      capturedTrips!.start({ source: 'linear', switchAccount: false })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(capturedTrips?.showSignIn).not.toBeNull()
    await act(async () => {
      capturedTrips!.showSignIn!({
        kind: 'linear-setup',
        workspaceId: undefined,
        from: { kind: 'list' }
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(createBrowser).not.toHaveBeenCalled()
    expect(mockSignInSheetProps.at(-1)?.tab?.browserPageId).toBe('page-42')
  })

  it('opens a new browser tab when host session.tabs.list confirms the sign-in tab was closed (STA-21490)', async () => {
    const createBrowser = vi.fn()
    const client = makeClient(async (method): Promise<RpcResponse> => {
      if (method === 'bots.connect.start') {
        return {
          id: '1',
          ok: true,
          result: {
            ok: true,
            value: { tripId: 'trip-2', authorizeUrl: 'https://linear.app/oauth-closed' }
          }
        }
      }
      if (method === 'browser.tabCreate') {
        return { id: '2', ok: true, result: { browserPageId: 'page-gone' } }
      }
      if (method === 'bots.connect.wait') {
        return await new Promise<RpcResponse>(() => {})
      }
      if (method === 'session.tabs.list') {
        return {
          id: '3',
          ok: true,
          result: { worktree: 'id:wt-1', snapshotVersion: 3, tabs: [] }
        }
      }
      return { id: 'x', ok: true, result: {} }
    })

    const initialTabs: MobileSessionTab[] = []
    const controller = makeHostController({
      routeBot: makeRouteBot(),
      client,
      sessionTabs: initialTabs,
      sessionTabsRef: { current: initialTabs },
      handleCreateBrowserRef: { current: createBrowser }
    })

    mount(createElement(MobileSessionBotItemsHost, { controller }))
    mount(createElement(PublishedPageHost, { hostId: 'host-1', worktreeId: 'wt-1' }))

    await act(async () => {
      capturedTrips!.start({ source: 'linear', switchAccount: false })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      capturedTrips!.showSignIn!({
        kind: 'linear-setup',
        workspaceId: undefined,
        from: { kind: 'list' }
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(createBrowser).toHaveBeenCalledTimes(1)
    expect(createBrowser).toHaveBeenCalledWith('https://linear.app/oauth-closed')
  })

  it('falls back to opening a browser tab if host session.tabs.list throws during showSignIn (STA-21490)', async () => {
    const createBrowser = vi.fn()
    const client = makeClient(async (method): Promise<RpcResponse> => {
      if (method === 'bots.connect.start') {
        return {
          id: '1',
          ok: true,
          result: {
            ok: true,
            value: { tripId: 'trip-3', authorizeUrl: 'https://linear.app/oauth-err' }
          }
        }
      }
      if (method === 'browser.tabCreate') {
        return { id: '2', ok: true, result: { browserPageId: 'page-err' } }
      }
      if (method === 'bots.connect.wait') {
        return await new Promise<RpcResponse>(() => {})
      }
      if (method === 'session.tabs.list') {
        throw new Error('offline')
      }
      return { id: 'x', ok: true, result: {} }
    })

    const initialTabs: MobileSessionTab[] = []
    const controller = makeHostController({
      routeBot: makeRouteBot(),
      client,
      sessionTabs: initialTabs,
      sessionTabsRef: { current: initialTabs },
      handleCreateBrowserRef: { current: createBrowser }
    })

    mount(createElement(MobileSessionBotItemsHost, { controller }))
    mount(createElement(PublishedPageHost, { hostId: 'host-1', worktreeId: 'wt-1' }))

    await act(async () => {
      capturedTrips!.start({ source: 'linear', switchAccount: false })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      capturedTrips!.showSignIn!({
        kind: 'linear-setup',
        workspaceId: undefined,
        from: { kind: 'list' }
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(createBrowser).toHaveBeenCalledTimes(1)
    expect(createBrowser).toHaveBeenCalledWith('https://linear.app/oauth-err')
  })

  it('memoizes the published botItemsPage closure across unrelated session renders (STA-21491)', () => {
    const routeBot = makeRouteBot()
    const handleDictationToggle = vi.fn()
    const handleDictationPressIn = vi.fn()
    const handleDictationPressOut = vi.fn()
    const makeTabs = (count: number): MobileSessionTab[] =>
      Array.from({ length: count }, (_, i) => ({
        type: 'terminal',
        id: `t-${i}`,
        title: `Term ${i}`,
        isActive: i === 0,
        terminal: `h-${i}`
      }))

    const buildController = (count: number) => {
      const tabs = makeTabs(count)
      return makeHostController({
        routeBot,
        client: null,
        sessionTabs: tabs,
        sessionTabsRef: { current: tabs },
        activeSessionTabId: count > 0 ? 't-0' : null,
        browserScreencastSupported: false,
        handleDictationToggle,
        handleDictationPressIn,
        handleDictationPressOut
      })
    }

    const seenHosts: (BotItemsPageHost | null)[] = []
    function Reader() {
      const host = useBotItemsPageHost(botItemsPageKey('host-1', 'wt-1'))
      seenHosts.push(host)
      return null
    }

    const r = mount(createElement(MobileSessionBotItemsHost, { controller: buildController(1) }))
    mount(createElement(Reader))
    const firstHost = seenHosts.at(-1)
    expect(firstHost).not.toBeNull()

    act(() => {
      r.update(createElement(MobileSessionBotItemsHost, { controller: buildController(2) }))
    })
    const secondHost = seenHosts.at(-1)
    expect(secondHost).toBe(firstHost)
  })
})

function makeTerminalTab(id: string, title: string, handle: string): MobileSessionTab {
  return { type: 'terminal', id, title, terminal: handle, isActive: true }
}

function makeSnapshot(
  overrides: Partial<SessionTabsResult> & { snapshotVersion: number; tabs: MobileSessionTab[] }
): SessionTabsResult {
  return {
    worktree: 'id:wt-1',
    publicationEpoch: 'renderer:1',
    activeTabId: overrides.tabs[0]?.id ?? null,
    activeTabType: overrides.tabs[0]?.type ?? null,
    ...overrides
  }
}

type LiveTabHarnessControl = {
  applySessionTabs: (result: SessionTabsResult) => void
  setLocalSessionTabs: (tabs: MobileSessionTab[]) => void
}

function createTabApplicationStubRefs(client: RpcClient, initialMarker?: AppliedSnapshotMarker) {
  return {
    terminalsRef: { current: [] },
    appliedSnapshotMarkerRef: { current: initialMarker ?? { epoch: null, version: -1 } },
    appliedSessionTabsRevisionRef: { current: 0 },
    closedTabTombstonesRef: { current: new Map<string, number>() },
    closingTerminalTabsRef: { current: new Set() },
    terminalRowHandlesRef: { current: new Map() },
    activeSessionTabIdRef: { current: null },
    selectedSessionTabIdRef: { current: null },
    tabSwitchSeqRef: { current: 0 },
    markdownDocsRef: { current: new Map() },
    terminalDiagnosticsRef: { current: { tabsApplied: () => {} } },
    activeHandleRef: { current: null },
    visibleTerminalHandlesRef: { current: [] },
    activeSessionTabTypeRef: { current: null },
    pendingSelectionRef: { current: null },
    pendingBrowserFocusPageIdRef: { current: null },
    initialSessionAutoCreateRef: { current: { sawSessionTabs: false } },
    lastKnownTerminalCountRef: { current: 0 },
    clientRef: { current: client },
    creatingTerminalRef: { current: null },
    hostId: 'host-1',
    worktreeId: 'wt-1',
    setTerminals: () => {},
    setFileDocs: () => {},
    setTerminalsLoaded: () => {},
    setActiveHandle: () => {},
    setActiveSessionTabId: () => {},
    unsubscribeTerminal: () => {},
    subscribeToTerminal: () => true,
    setCreating: () => {},
    setSplitTerminalHandles: () => {}
  }
}

function LiveTabApplicationHostHarness({
  client,
  initialTabs,
  initialMarker,
  createBrowser,
  controlRef
}: {
  client: RpcClient
  initialTabs: MobileSessionTab[]
  initialMarker?: AppliedSnapshotMarker
  createBrowser: (url: string) => void
  controlRef: { current: LiveTabHarnessControl | null }
}) {
  const [routeBot] = useState(makeRouteBot)
  const [sessionTabs, setSessionTabs] = useState<MobileSessionTab[]>(initialTabs)
  const sessionTabsRef = useRef<MobileSessionTab[]>(initialTabs)
  const [stubScope] = useState(() => createTabApplicationStubRefs(client, initialMarker))
  const handleCreateBrowserRef = useRef<((url: string) => void) | undefined>(createBrowser)

  const tabApplication = useMobileSessionTabApplication(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies every property read by useMobileSessionTabApplication.
    { ...stubScope, setSessionTabs, sessionTabsRef } as unknown as Parameters<
      typeof useMobileSessionTabApplication
    >[0]
  )
  const { applySessionTabs } = tabApplication

  useEffect(() => {
    controlRef.current = {
      applySessionTabs: (result) => {
        applySessionTabs(result, 'stream')
      },
      setLocalSessionTabs: (tabs) => {
        sessionTabsRef.current = tabs
        setSessionTabs(tabs)
      }
    }
  }, [applySessionTabs, controlRef])

  const controller = {
    ...makeHostController({
      routeBot,
      client,
      sessionTabs,
      sessionTabsRef,
      handleCreateBrowserRef
    }),
    ...tabApplication
  }
  return createElement(MobileSessionBotItemsHost, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub merges real tabApplication into MobileSessionController.
    controller: controller as unknown as MobileSessionController
  })
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostStatusGates fixture for useSessionSnapshotGate.
const EMPTY_HOST_GATES = { hostCapabilities: [] } as unknown as HostStatusGates

async function flushMicrotasks() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

async function openFallbackSignInSheet(options: {
  initialTabs: MobileSessionTab[]
  initialMarker: AppliedSnapshotMarker
  directSnapshot: { publicationEpoch: string; snapshotVersion: number; tabs: MobileSessionTab[] }
}) {
  const createBrowser = vi.fn()
  const client = makeClient(async (method): Promise<RpcResponse> => {
    if (method === 'bots.connect.start') {
      return {
        id: '1',
        ok: true,
        result: {
          ok: true,
          value: { tripId: 'trip-1', authorizeUrl: 'https://linear.app/oauth' }
        }
      }
    }
    if (method === 'browser.tabCreate') {
      return { id: '2', ok: true, result: { browserPageId: 'page-42' } }
    }
    if (method === 'bots.connect.wait') {
      return await new Promise<RpcResponse>(() => {})
    }
    if (method === 'session.tabs.list') {
      return {
        id: '3',
        ok: true,
        result: { worktree: 'id:wt-1', ...options.directSnapshot }
      }
    }
    return { id: 'x', ok: true, result: {} }
  })

  const controlRef: { current: LiveTabHarnessControl | null } = { current: null }
  mount(
    createElement(
      HostStatusGatesContext.Provider,
      { value: EMPTY_HOST_GATES },
      createElement(LiveTabApplicationHostHarness, {
        client,
        initialTabs: options.initialTabs,
        initialMarker: options.initialMarker,
        createBrowser,
        controlRef
      })
    )
  )
  mount(createElement(PublishedPageHost, { hostId: 'host-1', worktreeId: 'wt-1' }))

  await act(async () => {
    capturedTrips!.start({ source: 'linear', switchAccount: false })
    await flushMicrotasks()
  })
  await act(async () => {
    capturedTrips!.showSignIn!({
      kind: 'linear-setup',
      workspaceId: undefined,
      from: { kind: 'list' }
    })
    await flushMicrotasks()
  })

  expect(createBrowser).not.toHaveBeenCalled()
  expect(mockSignInSheetProps.at(-1)?.tab?.browserPageId).toBe('page-42')
  return controlRef.current!
}

describe('useMobileConnectSignIn fallback persistence across unrelated sessionTabs updates (STA-21591)', () => {
  it('keeps MobileConnectSignInSheet open across terminal-only, stale, and non-authoritative updates until an authoritative fresh snapshot omits the tab', async () => {
    const fallbackTab = makeBrowserTab('page-42', 'https://linear.app/oauth')
    const term0 = makeTerminalTab('term-0', 'Shell', 'h-0')
    const control = await openFallbackSignInSheet({
      initialTabs: [term0],
      initialMarker: { epoch: 'renderer:1', version: 3 },
      directSnapshot: {
        publicationEpoch: 'renderer:1',
        snapshotVersion: 5,
        tabs: [term0, fallbackTab]
      }
    })

    // 1. Local terminal-only sessionTabs update (new array identity, no authoritative snapshot).
    act(() => {
      control.setLocalSessionTabs([term0, makeTerminalTab('term-local', 'New Shell', 'h-local')])
    })
    expect(mockSignInSheetProps.at(-1)?.tab?.browserPageId).toBe('page-42')

    // 2. Stale authoritative snapshot (version 4 <= captured version 5) updates terminal title.
    act(() => {
      control.applySessionTabs(
        makeSnapshot({
          snapshotVersion: 4,
          tabs: [makeTerminalTab('term-0', 'Shell — busy', 'h-0')]
        })
      )
    })
    expect(mockSignInSheetProps.at(-1)?.tab?.browserPageId).toBe('page-42')

    // 3. Non-authoritative snapshot (clientHostedPagesUnreconciled: true) omits browser tabs.
    const term0Unreconciled = makeTerminalTab('term-0', 'Shell — restarted', 'h-0')
    act(() => {
      control.applySessionTabs(
        makeSnapshot({
          snapshotVersion: 6,
          clientHostedPagesUnreconciled: true,
          tabs: [term0Unreconciled]
        })
      )
    })
    expect(mockSignInSheetProps.at(-1)?.tab?.browserPageId).toBe('page-42')

    // 4. Non-authoritative unpublished placeholder snapshot omits all tabs.
    act(() => {
      control.applySessionTabs(
        makeSnapshot({
          publicationEpoch: UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH,
          snapshotVersion: 0,
          tabs: []
        })
      )
    })
    expect(mockSignInSheetProps.at(-1)?.tab?.browserPageId).toBe('page-42')

    // 5. Authoritative fresh snapshot (version 7 > captured version 5) confirms the tab was closed.
    act(() => {
      control.applySessionTabs(
        makeSnapshot({
          publicationEpoch: 'renderer:1',
          snapshotVersion: 7,
          tabs: [term0Unreconciled]
        })
      )
    })
    expect(mockSignInSheetProps.at(-1)?.tab).toBeNull()
  })

  it('hands off cleanly to the live browser tab when an authoritative snapshot catches up and closes when later removed', async () => {
    const fallbackTab = makeBrowserTab('page-42', 'https://linear.app/oauth')
    const term0 = makeTerminalTab('term-0', 'Shell', 'h-0')
    const control = await openFallbackSignInSheet({
      initialTabs: [term0],
      initialMarker: { epoch: 'renderer:1', version: 3 },
      directSnapshot: {
        publicationEpoch: 'renderer:1',
        snapshotVersion: 5,
        tabs: [term0, fallbackTab]
      }
    })

    act(() => {
      control.setLocalSessionTabs([term0, makeTerminalTab('term-1', 'Build', 'h-1')])
    })
    expect(mockSignInSheetProps.at(-1)?.tab?.browserPageId).toBe('page-42')

    const rendersBeforeHandoff = mockSignInSheetProps.length
    const liveTabUpdated: MobileBrowserTab = {
      ...fallbackTab,
      title: 'Linear — Authorize',
      url: 'https://linear.app/oauth/authorize'
    }
    act(() => {
      control.applySessionTabs(makeSnapshot({ snapshotVersion: 6, tabs: [term0, liveTabUpdated] }))
    })
    expect(mockSignInSheetProps.at(-1)?.tab).toEqual(liveTabUpdated)
    expect(
      mockSignInSheetProps
        .slice(rendersBeforeHandoff)
        .every((entry) => entry.tab?.browserPageId === 'page-42')
    ).toBe(true)

    act(() => {
      control.applySessionTabs(makeSnapshot({ snapshotVersion: 7, tabs: [term0] }))
    })
    expect(mockSignInSheetProps.at(-1)?.tab).toBeNull()
  })

  it('closes the fallback sheet when a fresh authoritative snapshot confirms absence with identical sessionTabs', async () => {
    const fallbackTab = makeBrowserTab('page-42', 'https://linear.app/oauth')
    const control = await openFallbackSignInSheet({
      initialTabs: [],
      initialMarker: { epoch: 'renderer:1', version: 1 },
      directSnapshot: {
        publicationEpoch: 'renderer:1',
        snapshotVersion: 2,
        tabs: [fallbackTab]
      }
    })

    // Authoritative fresh snapshot with identical empty tabs ([]) skips setSessionTabs yet still closes the sheet.
    act(() => {
      control.applySessionTabs(makeSnapshot({ snapshotVersion: 3, tabs: [] }))
    })
    expect(mockSignInSheetProps.at(-1)?.tab).toBeNull()
  })
})
