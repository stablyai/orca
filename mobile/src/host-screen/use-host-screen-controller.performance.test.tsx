// STA-26025 (introduced by PR #62393): keeping `<HostScreen embedded hidden />` mounted off-screen
// left worktree/relay/repo/project-section polling, push-driven refetches, repo icon fetches,
// bot listing reads/timers, and bot chat-tree reads running while the sidebar was collapsed.
import { createElement, useEffect } from 'react'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
} from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { readHostBots, hostBotsKey } from '../bots/host-bots-read'
import { keepServerBotListing } from '../bots/kept-server-bot-listings'
import { hostBotFoldKey } from '../bots/host-bot-fold-key'
import { toggleHostBotListOpen } from '../bots/host-bot-list-opens-store'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { ConnectionState } from '../transport/connection/connection-state'
import { useHostScreenController, type HostScreenController } from './use-host-screen-controller'
import {
  forgetRememberedSidebarFeeds,
  useHostSidebarFeed,
  type HostSidebarFeedControls
} from './sidebar-feed/use-host-sidebar-feed'

const { appStateListeners, mockAppState } = vi.hoisted(() => {
  const listeners = new Set<(state: string) => void>()
  const appState: {
    currentState: string
    addEventListener: (
      type: 'change',
      listener: (state: string) => void
    ) => { remove: () => boolean }
  } = {
    currentState: 'active',
    addEventListener: (_type, listener) => {
      listeners.add(listener)
      return { remove: () => listeners.delete(listener) }
    }
  }
  return {
    appStateListeners: listeners,
    mockAppState: appState
  }
})

let activeClient: FakeRpcClient | null = null
let activeConnState: ConnectionState = 'connected'
let activeCapabilities: readonly string[] = []

vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }))
vi.mock('expo-notifications', () => ({}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {}
}))

vi.mock('react-native', () => ({
  AppState: mockAppState,
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  usePathname: () => '/h/host-1/session/wt-1',
  useFocusEffect: (effect: () => void | (() => void)) => {
    useEffect(effect, [effect])
  }
}))

vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))

vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? ''
}))

vi.mock('../navigation/route-handoff', () => ({
  useRouteHandoff: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
}))

vi.mock('../layout/responsive-layout', () => ({
  useResponsiveLayout: () => ({ isWideLayout: true, contentMaxWidth: 960 })
}))

vi.mock('../hooks/use-active-worktree-scroll', () => ({
  useActiveWorktreeScroll: () => ({
    sectionListRef: { current: null },
    onScrollToIndexFailed: () => {}
  })
}))

vi.mock('../components/host-connection/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => ({
    hostCapabilities: activeCapabilities,
    statusPending: false,
    statusReadable: true,
    floatingWorkspaceEnabled: false,
    hostInstallationId: 'inst-1'
  })
}))

vi.mock('../transport/connection/client-context', () => ({
  useRpcClientContext: () => ({
    getAllClients: () => []
  })
}))

vi.mock('../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: activeClient, state: activeConnState }),
  useForgetHostClient: () => vi.fn(),
  useForceReconnect: () => vi.fn()
}))

vi.mock('../transport/connection/client-context-connection-metrics', () => ({
  useLastConnectedAt: () => 10_000,
  useReconnectAttempt: () => 0,
  useRelayRecoveryStatus: () => ({ relayRecovery: 'none' as const, relayOutage: null })
}))

vi.mock('../host-catalog/host-store', () => ({
  peekHosts: () => [{ id: 'host-1', name: 'Desk', endpoint: 'wss://desk.test' }],
  loadHosts: async () => [{ id: 'host-1', name: 'Desk', endpoint: 'wss://desk.test' }]
}))

vi.mock('../host-catalog/host-connection-history', () => ({
  updateLastConnected: async () => {}
}))

vi.mock('../host-descriptors/use-host-display', () => ({
  useHostDisplay: () => ({ title: 'Desk', machineLine: null, descriptorLine: null })
}))

vi.mock('../host-descriptors/host-descriptor-store', () => ({
  useHostDescriptor: () => ({ platform: 'darwin' as const })
}))

vi.mock('../storage/preferences', () => ({
  loadPinnedIds: async () => new Set<string>(),
  savePinnedIds: async () => {}
}))

vi.mock('../storage/mirrored-storage-keys', () => ({
  readMirroredKeyOrStore: async () => null,
  subscribeMirroredKey: () => () => {}
}))

vi.mock('../worktree/execution-hosts/direct-pairing-installations-read', () => ({
  readDirectPairingInstallations: async () => new Set<string>()
}))

let disk: unknown[] = []
vi.mock('../bots/kept-server-bot-listings', () => ({
  readKeptServerBotListings: async () => disk,
  keepServerBotListing: vi.fn()
}))

function createAutoAnsweringClient(): {
  client: FakeRpcClient
  setConnState: (next: ConnectionState) => void
} {
  let state: ConnectionState = 'connected'
  let iconAttempts = 0
  const client = createFakeRpcClient({
    getState: () => state,
    getLastConnectedAt: () => 10_000
  })
  const originalSend = client.sendRequest
  let reqSeq = 0
  client.sendRequest = (method, params, options) => {
    const promise = originalSend(method, params, options)
    const pending = client.requests.at(-1)!
    const id = `r-${++reqSeq}`
    if (method === 'worktree.ps') {
      pending.resolve(
        rpcSuccess(id, {
          snapshotId: `snap-${reqSeq}`,
          worktrees: [
            {
              worktreeId: 'wt-1',
              repoId: 'repo-1',
              repo: 'orca',
              branch: 'main',
              displayName: 'main',
              path: '/tmp/orca',
              liveTerminalCount: 1,
              hasAttachedPty: false,
              unread: false,
              isPinned: false,
              linkedPR: null
            },
            {
              worktreeId: 'home-bot-1',
              repoId: 'repo-bot',
              repo: 'bot',
              branch: '',
              displayName: 'Helper',
              path: '/tmp/bot',
              liveTerminalCount: 0,
              hasAttachedPty: false,
              unread: false,
              isPinned: false,
              linkedPR: null,
              botHome: true
            }
          ]
        })
      )
    } else if (method === 'repo.list') {
      pending.resolve(
        rpcSuccess(id, {
          snapshotId: `repo-snap-${reqSeq}`,
          repos: [{ id: 'repo-1', displayName: 'orca', path: '/tmp/orca' }],
          repoIconIds: { 'local|repo-1': 'icon-1' }
        })
      )
    } else if (method === 'sidebarInputs.repoIcons') {
      iconAttempts += 1
      pending.resolve(
        rpcSuccess(id, {
          icons: [
            {
              id: 'icon-1',
              // Return null on attempt 1 so a reconnect makes it retryable, pinning the hidden gate.
              dataUrl: iconAttempts === 1 ? null : 'data:image/png;base64,OK'
            }
          ]
        })
      )
    } else if (method === 'mobileRelay.projectSections') {
      pending.resolve(rpcSuccess(id, { catalog: null }))
    } else if (method === 'projectGroup.list') {
      pending.resolve(rpcSuccess(id, { groups: [] }))
    } else if (method === 'mobileRelay.hosts.list') {
      pending.resolve(rpcSuccess(id, { hosts: [] }))
    } else if (method === 'ui.get') {
      pending.resolve(rpcSuccess(id, { ui: {} }))
    } else if (method === 'settings.get') {
      pending.resolve(rpcSuccess(id, { settings: {} }))
    } else if (method === 'status.get') {
      pending.resolve(
        rpcSuccess(id, {
          capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY, ...activeCapabilities]
        })
      )
    } else if (method === 'worktree.lineageList') {
      pending.resolve(rpcSuccess(id, { lineage: {}, workspaceLineage: {} }))
    } else if (method === 'bots.upNext.unseen') {
      pending.resolve(rpcSuccess(id, { unseen: {} }))
    } else if (method === 'bots.chats') {
      pending.resolve(rpcSuccess(id, { chats: [] }))
    } else if (method === 'bots.access.list') {
      pending.resolve(rpcSuccess(id, { requests: [] }))
    } else if (method === 'bots.list') {
      pending.resolve(
        rpcSuccess(id, {
          botsEnabled: true,
          hideBotCreatedWorkspaces: false,
          bots: [
            {
              id: 'bot-1',
              name: 'Helper',
              folder: 'helper',
              folderWorkspaceId: 'home-bot-1',
              avatar: null,
              paused: false,
              agent: 'claude',
              notifications: {
                needsPermission: true,
                taskComplete: true,
                couldNotFinish: true
              },
              slack: null,
              linear: null,
              github: null,
              members: []
            }
          ]
        })
      )
    } else if (method === 'bots.groups.list') {
      pending.resolve(rpcSuccess(id, { groups: [] }))
    } else if (method === 'bots.chats.own') {
      pending.resolve(rpcSuccess(id, { chats: {} }))
    } else if (method === 'bots.chatTree') {
      pending.resolve(
        rpcSuccess(id, {
          chats: [
            {
              sessionId: 'chat-1',
              title: 'Home',
              isHome: true,
              status: 'idle',
              updatedAt: 10_000,
              workers: []
            }
          ],
          workspaceChats: {}
        })
      )
    } else {
      pending.resolve(rpcSuccess(id, {}))
    }
    return promise
  }
  return {
    client,
    setConnState: (next) => {
      state = next
      activeConnState = next
      client.pushState(next)
    }
  }
}

describe('useHostScreenController hidden embedded sidebar perf contract', () => {
  let renderer: ReactTestRenderer | undefined
  let queryClient: QueryClient | undefined
  let openedBotFoldKey: string | null = null

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
    queryClient?.clear()
    queryClient = undefined
    if (openedBotFoldKey !== null) {
      toggleHostBotListOpen('host-1', openedBotFoldKey)
      openedBotFoldKey = null
    }
    disk = []
    activeClient = null
    activeConnState = 'connected'
    activeCapabilities = []
    appStateListeners.clear()
    mockAppState.currentState = 'active'
    focusManager.setFocused(undefined)
    forgetRememberedSidebarFeeds()
    vi.useRealTimers()
  })
  // #69639 was reverted in #70671 because workspace rows triggered a second wave of bot reads.
  it.each([0, 3, 6])(
    'holds six listings across row delivery after %i answers',
    async (answered) => {
      vi.useFakeTimers()
      focusManager.setFocused(true)
      activeCapabilities = [
        MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
        MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
      ]
      const { client, setConnState } = createAutoAnsweringClient()
      activeClient = client
      queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const local = LOCAL_EXECUTION_HOST_ID
      const detailRead = () => readHostBots(client, hostBotsKey('host-1'))
      const relays = Array.from({ length: 5 }, (_, i) => `runtime:server-${i}` as const)
      const hosts: string[] = [local, ...relays]
      let order = relays
      let down = false
      let generation = 1
      client.getLastConnectedAt = () => generation
      const gate = () => Promise.withResolvers<void>()
      const [rows, bots, discovery, old] = [gate(), gate(), gate(), gate()]
      const first = relays[0]!
      const core = `bots.list worktree.lineageList bots.upNext.unseen
        folderWorkspace.list bots.chats.own bots.groups.list`.split(/\s+/)
      const calls: string[] = []
      const starts = (m = 'bots.list', log = calls) =>
        log.filter((c) => c.endsWith(`/${m}`)).map((c) => c.split('/')[0])
      const takeStarts = () => starts('bots.list', calls.splice(0))
      const send = client.sendRequest
      let fail = ''
      const hostId = relays[4]!
      const groups = answered === 3 ? [{ id: 'saved', name: 'Saved' }] : []
      const saved = { kind: 'listed', hostId, installationId: hostId, bots: [], groups }
      disk = answered === 3 ? [saved] : []
      let partialHost = answered === 3 ? hostId : ''
      let expires = 0
      let install = ''
      let hold = bots
      client.sendRequest = async (method, params, options) => {
        const exec = String(options?.envelope?.executionHost ?? local)
        if (core.includes(method)) {
          calls.push(`${exec}/${method}`)
        }
        if (method === 'mobileRelay.hosts.list') {
          await (answered === 6 ? undefined : discovery.promise)
          return rpcSuccess('servers', {
            hosts: order.map((hostId) => ({
              hostId,
              label: hostId + order.indexOf(hostId),
              installationId: hostId === first ? hostId + install : hostId,
              health: down && hostId === first ? 'disconnected' : 'available',
              relay: down && hostId === first ? 'unavailable' : 'ready'
            }))
          })
        }
        if (method === 'worktree.ps') {
          await rows.promise
        }
        const miss = exec === partialHost && ['bots.groups.list', 'bots.chats.own'].includes(method)
        if (miss || (method === 'bots.list' && exec === fail)) {
          throw new Error('unavailable')
        }
        if (method === 'bots.list') {
          if (hosts.indexOf(exec) >= answered) {
            await hold.promise
          }
          return rpcSuccess('bots', {
            botsEnabled: true,
            hideBotCreatedWorkspaces: false,
            needsYouStaleInMs: exec === first && expires ? expires - Date.now() : undefined,
            bots: []
          })
        }
        return send(method, params, options)
      }
      let screen: HostScreenController
      function Probe({ hidden }: { hidden: boolean }) {
        screen = useHostScreenController({ embedded: true, hostId: 'host-1', hidden })
        return null
      }
      const advance = (ms = 20) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
      const tick = async (run: () => void) => {
        await act(async () => run())
        await advance()
      }
      const pull = () => tick(() => void screen.catalog.onRefresh())
      const show = (hidden = false, second = false) =>
        tick(() => {
          const probe = createElement(Probe, { hidden })
          const provider = { client: queryClient! }
          renderer ??= create(createElement(QueryClientProvider, provider))
          renderer.update(createElement(QueryClientProvider, provider, probe, second && probe))
        })
      const emit = (type: string, kinds?: string[], subscriptionId = 'a') =>
        client.streams
          .filter((s) => s.method === 'runtime.clientEvents.subscribe' && !s.unsubscribes)
          .forEach((s) => s.emit({ type, kinds, subscriptionId, botId: 'bot-1' }))
      await show()
      expect(starts()).toHaveLength(answered === 6 ? 6 : 1)
      discovery.resolve()
      await tick(() => emit('ready'))
      expect(starts().sort()).toEqual([...hosts].sort())
      expect(starts('bots.groups.list')).toHaveLength(answered)
      await tick(rows.resolve)
      expect(screen!.displayWorktrees.length).toBeGreaterThan(0)
      expect(starts()).toHaveLength(6)
      const worktrees = screen!.state.worktrees
      for (const rows of [worktrees.toReversed(), worktrees.slice(1), worktrees]) {
        await tick(() => screen.state.setWorktrees(rows))
      }
      await pull()
      await show(false, true)
      expect(screen!.bots).toHaveLength(answered + disk.length)
      if (!answered) {
        const detail = detailRead()
        await advance(10)
        await show(true)
        vi.mocked(keepServerBotListing).mockClear()
        await tick(bots.resolve)
        expect((await detail).kind).toBe('bots')
        expect(screen!.bots).toHaveLength(0)
        expect(keepServerBotListing).not.toHaveBeenCalled()
        await show()
        expect(keepServerBotListing).toHaveBeenCalledTimes(5)
      } else {
        await tick(bots.resolve)
      }
      expect(screen!.bots.find((l) => l.hostId === hostId)).toMatchObject({ groups })
      order = relays.toReversed()
      const relayChanged = () => tick(() => emit('relayHostsChanged'))
      await relayChanged()
      await show(true)
      await show()
      await pull()
      const expected = hosts.flatMap((host) => core.map((method) => `${host}/${method}`))
      expect(calls.splice(0).sort()).toEqual(expected.sort())
      if (answered !== 0) {
        await tick(() => emit('ready', undefined, 'switch'))
        expect(takeStarts().sort()).toEqual([...hosts].sort())
        return
      }
      hold = gate()
      await tick(() => emit('botsChanged', ['status']))
      await tick(() => ['workers', 'threads', 'status'].forEach((k) => emit('botsChanged', [k])))
      await show(true)
      await tick(hold.resolve)
      expect(starts()).toEqual([local])
      await show()
      expect(starts('folderWorkspace.list')).toEqual([local])
      expect(starts('bots.chats.own')).toEqual([local])
      expect(takeStarts()).toEqual([local, local])
      const expectRelayReads = (action: Promise<void>, n = 1) =>
        action.then(() => expect(takeStarts()).toEqual(Array(n).fill(first)))
      const createBot = () => tick(() => screen.newBot.created(first))
      await expectRelayReads(createBot())
      down = true
      await expectRelayReads(relayChanged(), 0)
      fail = first
      down = false
      await expectRelayReads(relayChanged())
      await expectRelayReads(pull())
      const exhaust = async () => {
        for (const ms of [3000, 6000, 12000, 24000, 48000, 96000]) {
          await advance(ms)
        }
      }
      await expectRelayReads(exhaust(), 5)
      fail = ''
      await expectRelayReads(pull())
      focusManager.setFocused(false)
      await tick(() => focusManager.setFocused(true))
      expect(takeStarts().sort()).toEqual([...hosts].sort())
      partialHost = first
      install = '-replacement'
      await expectRelayReads(relayChanged())
      const server = () => screen.bots.find((entry) => entry.hostId === first)
      expect(server()).not.toHaveProperty('groups')
      const find = vi.spyOn(queryClient.getQueryCache(), 'find')
      const timeout = vi.spyOn(globalThis, 'setTimeout')
      await tick(() => emit('botsChanged', ['status']))
      expect(find).not.toHaveBeenCalled()
      expect(timeout.mock.calls.filter(([, ms]) => ms && ms > 2500 && ms <= 3000)).toHaveLength(0)
      vi.restoreAllMocks()
      expect(takeStarts()).toEqual([local])
      await expectRelayReads(exhaust(), 5)
      await expectRelayReads(createBot())
      partialHost = ''
      expires = Date.now() + 8000
      await advance(4000)
      await expectRelayReads(createBot(), 2)
      fail = first
      await advance(5000)
      await expectRelayReads(exhaust(), 6)
      expect(server()).toMatchObject({ kind: 'listed', groups: [], ownChats: {} })
      fail = ''
      expires = 0
      await expectRelayReads(pull(), 0)
      partialHost = first
      setConnState('reconnecting')
      await show()
      generation = Date.now()
      setConnState('connected')
      await show()
      await tick(() => emit('ready', undefined, 'b'))
      await tick(() => emit('ready', undefined, 'b'))
      expect(takeStarts().sort()).toEqual([...hosts].sort())
      expect(server()).toMatchObject({ groups: [], ownChats: {} })
      fail = first
      await expectRelayReads(exhaust(), 6)
      hold = old
      const stale = detailRead()
      await advance(10)
      generation++
      hold = bots
      const current = detailRead()
      await advance(10)
      old.resolve()
      expect((await stale).kind).toBe('unreadable')
      expect((await current).kind).toBe('bots')
      expect(starts()).toEqual([local, local])
    }
  )

  it('sends zero polling, push, icon, or reconnect RPCs while hidden and revalidates once on reveal without clearing cached rows', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    focusManager.setFocused(true)

    activeCapabilities = [
      WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
      MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
      MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY,
      MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY
    ]
    const { client, setConnState } = createAutoAnsweringClient()
    activeClient = client
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient = cache

    // Open bot-1 before mount so useHostBotChatTrees actively reads its chat tree while visible.
    openedBotFoldKey = hostBotFoldKey(LOCAL_EXECUTION_HOST_ID, 'home-bot-1')
    toggleHostBotListOpen('host-1', openedBotFoldKey)

    let latest: HostScreenController | null = null
    function Probe({ hidden }: { hidden: boolean }) {
      latest = useHostScreenController({ embedded: true, hostId: 'host-1', hidden })
      return null
    }

    await act(async () => {
      renderer = create(
        createElement(
          QueryClientProvider,
          { client: cache },
          createElement(Probe, { hidden: false })
        )
      )
      await vi.advanceTimersByTimeAsync(10)
    })

    // Mark the shared event stream live as a real connected host does.
    await act(async () => {
      for (const stream of client.streams) {
        if (stream.method === 'runtime.clientEvents.subscribe') {
          stream.emit({ type: 'ready' })
        }
      }
      await vi.advanceTimersByTimeAsync(10)
    })

    // Verify initial visible load populated rows, icons, bots, and chat tree.
    expect(latest!.displayWorktrees).toHaveLength(2)
    const initialMethods = client.requests.map((req) => req.method)
    expect(initialMethods).toContain('worktree.ps')
    expect(initialMethods).toContain('repo.list')
    expect(initialMethods).toContain('sidebarInputs.repoIcons')
    expect(initialMethods).toContain('bots.list')
    expect(initialMethods).toContain('bots.chatTree')

    // Hide the embedded sidebar.
    await act(async () => {
      renderer!.update(
        createElement(
          QueryClientProvider,
          { client: cache },
          createElement(Probe, { hidden: true })
        )
      )
      await vi.advanceTimersByTimeAsync(10)
    })

    // Cached rows stay intact while hidden (no empty flicker).
    expect(latest!.displayWorktrees).toHaveLength(2)

    const countBeforeHiddenActivity = client.requests.length

    // Advance past every poll interval, emit push events, bounce AppState background -> active,
    // and drop + reconnect the client while the sidebar stays hidden.
    await act(async () => {
      for (const stream of client.streams) {
        if (stream.method === 'runtime.clientEvents.subscribe') {
          stream.emit({ type: 'worktreesChanged' })
          stream.emit({ type: 'worktreeRowsChanged' })
          stream.emit({ type: 'reposChanged' })
          stream.emit({ type: 'relayHostRowsChanged' })
          stream.emit({ type: 'relayHostsChanged' })
          stream.emit({ type: 'workspaceViewChanged' })
          stream.emit({ type: 'botsChanged', botId: 'bot-1', kinds: ['chats', 'threads'] })
          stream.emit({ type: 'ready' })
        }
      }
      setConnState('reconnecting')
      renderer!.update(
        createElement(
          QueryClientProvider,
          { client: cache },
          createElement(Probe, { hidden: true })
        )
      )
      await vi.advanceTimersByTimeAsync(1_000)
      setConnState('connected')
      renderer!.update(
        createElement(
          QueryClientProvider,
          { client: cache },
          createElement(Probe, { hidden: true })
        )
      )
      mockAppState.currentState = 'background'
      appStateListeners.forEach((listener) => listener('background'))
      focusManager.setFocused(false)
      await vi.advanceTimersByTimeAsync(65_000)
      mockAppState.currentState = 'active'
      appStateListeners.forEach((listener) => listener('active'))
      focusManager.setFocused(true)
      await vi.advanceTimersByTimeAsync(5_000)
    })

    const hiddenMethods = client.requests.slice(countBeforeHiddenActivity).map((req) => req.method)
    expect(hiddenMethods).toEqual([])

    // Reveal the sidebar: cached rows stay populated and each stale domain revalidates once.
    const countBeforeReveal = client.requests.length
    await act(async () => {
      renderer!.update(
        createElement(
          QueryClientProvider,
          { client: cache },
          createElement(Probe, { hidden: false })
        )
      )
      await vi.advanceTimersByTimeAsync(10)
    })

    expect(latest!.displayWorktrees).toHaveLength(2)
    const revealMethods = client.requests.slice(countBeforeReveal).map((req) => req.method)
    expect(revealMethods.filter((method) => method === 'worktree.ps')).toHaveLength(1)
    expect(revealMethods.filter((method) => method === 'repo.list')).toHaveLength(1)
    expect(revealMethods.filter((method) => method === 'sidebarInputs.repoIcons')).toHaveLength(1)
    expect(revealMethods.filter((method) => method === 'mobileRelay.projectSections')).toHaveLength(
      1
    )
    expect(revealMethods.filter((method) => method === 'bots.list')).toHaveLength(1)
    expect(revealMethods.filter((method) => method === 'bots.chatTree')).toHaveLength(1)
    expect(revealMethods.filter((method) => method === 'ui.get')).toHaveLength(1)
  })

  it('stops sidebar feed retries while inactive and revalidates when active again without clearing cached state', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const client = createFakeRpcClient()
    const origSend = client.sendRequest
    client.sendRequest = (method, params, options) => {
      const promise = origSend(method, params, options)
      client.requests.at(-1)!.resolve({
        id: 'fail',
        ok: false,
        error: { code: 'internal_error', message: 'transient' }
      })
      return promise
    }

    let controls: HostSidebarFeedControls | null = null
    function FeedProbe({ active }: { active: boolean }) {
      controls = useHostSidebarFeed(client, 'host-1', active)
      return null
    }

    await act(async () => {
      renderer = create(createElement(FeedProbe, { active: true }))
    })
    // Trigger initial read which fails and schedules a 1s retry timer.
    await act(async () => {
      controls!.triggers.refresh()
      await Promise.resolve()
    })
    expect(client.requests).toHaveLength(1)

    // Deactivate before the retry timer fires: pending retries and trigger calls must send 0 RPCs.
    await act(async () => {
      renderer!.update(createElement(FeedProbe, { active: false }))
    })
    await act(async () => {
      controls!.triggers.refresh()
      controls!.triggers.changed({ generation: 'gen-1', revision: 2 })
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(client.requests).toHaveLength(1)

    // Reactivate and refresh once: sends exactly one new read.
    await act(async () => {
      renderer!.update(createElement(FeedProbe, { active: true }))
    })
    await act(async () => {
      controls!.triggers.refresh()
      await Promise.resolve()
    })
    expect(client.requests).toHaveLength(2)
  })
})
