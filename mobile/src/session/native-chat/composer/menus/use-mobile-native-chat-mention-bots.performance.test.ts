// Guards #69245: opening `@` on mobile reads only the active host's bot roster,
// without fanning out bot-listing or SOUL.md reads across paired/relayed hosts.
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/bot-runtime-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  MOBILE_RELAY_HOSTS_LIST_METHOD,
  type MobileRelayHost
} from '../../../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { PairedServerListItem } from '../../../../../../src/shared/rpc-contract/paired-server-asks-params'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../src/shared/testing/operation-count.test-support'
import {
  publishHostBotOthersWork,
  publishHostBots,
  publishHostBotStatuses,
  useAllListedHostBots
} from '../../../../bots/host-bot-store'
import { hostBotsKey } from '../../../../bots/host-bots-read'
import type { PhoneBot } from '../../../../bots/host-bots-operations'
import { HostStatusGatesContext } from '../../../../components/host-connection/host-protocol-gates-context'
import type { HostCatalogEntry } from '../../../../host-catalog/host-profile'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { retainHostEventRouter } from '../../../../query/host-event-router'
import { relayHostsFeed } from '../../../../worktree/execution-hosts/relay-hosts-feed'
import { useMobileNativeChatMentionBotMenu } from './use-mobile-native-chat-mention-bot-menu'
import {
  useMobileNativeChatMentionBots,
  type MentionBots
} from './use-mobile-native-chat-mention-bots'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))

vi.mock('expo-constants', () => ({ default: {} }))
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }))
vi.mock('expo-notifications', () => ({}))
vi.mock('expo-network', () => ({
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
  addNetworkStateListener: () => ({ remove: () => {} })
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {}
}))

const catalogState = vi.hoisted(() => {
  const entries: HostCatalogEntry[] = []
  const clients: { hostId: string; client: FakeRpcClient }[] = []
  const listeners = new Set<() => void>()
  return { entries, clients, listeners }
})

vi.mock('../../../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => catalogState.entries
}))

const rpcCtx = {
  getAllClients: () => catalogState.clients,
  subscribeAllHosts: (l: () => void) => {
    catalogState.listeners.add(l)
    return () => catalogState.listeners.delete(l)
  }
}

vi.mock('../../../../transport/connection/rpc-client-context-contract', () => ({
  useOptionalRpcClientContext: () => rpcCtx
}))

vi.mock('../../../../i18n/use-mobile-translation', () => {
  const translate = (_key: string, fallback?: string) => fallback ?? ''
  return { useMobileTranslation: () => translate }
})

vi.mock('./mobile-native-chat-recent-mentions', () => ({
  useMobileNativeChatRecentMentions: () => [],
  recordMobileNativeChatRecentMention: () => {}
}))

const CAPABILITIES = [
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY
] as const

const makeBot = (id: string, name: string): PhoneBot => ({
  id,
  name,
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  avatar: null,
  avatarColor: undefined,
  avatarOutfit: undefined,
  paused: false,
  agent: 'claude',
  permissionMode: undefined,
  launch: undefined,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  slackApps: undefined,
  linear: null,
  linearWorkspaces: undefined,
  github: null,
  google: undefined,
  lookAround: undefined,
  tidyUp: undefined,
  skillProjects: undefined,
  itemsStale: undefined,
  cancelledWaits: undefined,
  chatSessionId: null,
  chatStartedAt: undefined,
  offerAnswers: undefined,
  acceptedOffers: undefined,
  shareViewer: undefined,
  sharedFrom: undefined,
  createdAt: 1,
  updatedAt: 1
})

function makeRelayHosts(count: number): MobileRelayHost[] {
  return Array.from({ length: count }, (_, index) => ({
    hostId: `runtime:srv-${index}`,
    label: `Server ${index}`,
    health: 'available',
    relay: 'ready',
    installationId: `inst-srv-${index}`
  }))
}

function makePairedCatalog(count: number): HostCatalogEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `paired-${index}`,
    name: `Paired ${index}`,
    endpoint: `https://paired-${index}.example.test`,
    publicKeyB64: Buffer.from(`paired-key-${index}`).toString('base64'),
    lastConnected: 1,
    credentialStatus: 'ready',
    profile: null
  }))
}

function makePairedServers(count: number): PairedServerListItem[] {
  return Array.from({ length: count }, (_, index) => ({
    environmentId: `srv-${index}`,
    serverName: `Server ${index}`,
    serverKey: `key-${index}`,
    platform: 'linux',
    access: 'allowed',
    supported: true
  }))
}

function reqExec(args: readonly unknown[]): string | undefined {
  const env =
    typeof args[2] === 'object' && args[2] && 'envelope' in args[2] ? args[2].envelope : null
  return typeof env === 'object' &&
    env &&
    'executionHost' in env &&
    typeof env.executionHost === 'string'
    ? env.executionHost
    : undefined
}

function wireAutoResponses(
  client: FakeRpcClient,
  hosts: readonly MobileRelayHost[],
  pairedServers: readonly PairedServerListItem[],
  isEmptyServer: (exec: string) => boolean = () => false
): void {
  const answer = (method: string, params: unknown, exec?: string): unknown => {
    if (
      method === 'mobileRelay.request' &&
      typeof params === 'object' &&
      params !== null &&
      'method' in params &&
      typeof params.method === 'string'
    ) {
      return answer(params.method, 'params' in params ? params.params : undefined, exec)
    }
    if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
      return { hosts }
    }
    if (method === 'status.get') {
      return {
        capabilities: [...CAPABILITIES],
        hostDescriptor: { installationId: exec ? `inst-${exec}` : 'inst-desktop' },
        runtimeId: 'rt-desktop'
      }
    }
    if (method === 'bots.list') {
      return {
        bots:
          exec && isEmptyServer(exec)
            ? []
            : [makeBot(exec ? `bot-${exec}` : 'bot-1', exec ? `Bot ${exec}` : 'Helper')],
        botsEnabled: true,
        hideBotCreatedWorkspaces: false
      }
    }
    if (method === 'bots.roster') {
      return {
        bots: [
          {
            id: exec ? `bot-${exec}` : 'bot-1',
            specialty: exec ? `Serves ${exec}` : 'Reviews changes'
          }
        ]
      }
    }
    if (method === 'pairedServerAsks.servers') {
      return { servers: pairedServers }
    }
    return {}
  }
  const baseRequest = client.sendRequest.bind(client)
  client.sendRequest = (method, params, options) => {
    const promise = baseRequest(method, params, options)
    const pending = client.requests.at(-1)
    const exec =
      typeof options?.envelope?.executionHost === 'string'
        ? options.envelope.executionHost
        : undefined
    pending?.resolve(rpcSuccess(`rpc-${client.requests.length}`, answer(method, params, exec)))
    return promise
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    })
  }
}

const GATES_VALUE = {
  hostCapabilities: [...CAPABILITIES],
  desktopAppVersion: '1.0.0',
  compatVerdict: { kind: 'ok' as const },
  hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
  statusPending: false,
  statusReadable: true,
  floatingWorkspaceEnabled: false,
  hostInstallationId: 'inst-desktop'
}

function wrapProbe(qc: QueryClient, ...nodes: ReturnType<typeof createElement>[]) {
  return createElement(
    QueryClientProvider,
    { client: qc },
    createElement(HostStatusGatesContext.Provider, { value: GATES_VALUE }, ...nodes)
  )
}

describe('open @ menu operation-count contract (#69245)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps RPC reads flat across N and 10N paired hosts when opening @', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const pairedHostId = `host-mention-${size}`
          const hostKey = hostBotsKey(pairedHostId)
          catalogState.entries.splice(0, catalogState.entries.length, ...makePairedCatalog(size))
          const client = createFakeRpcClient()
          const relayHosts = makeRelayHosts(size)
          wireAutoResponses(client, relayHosts, makePairedServers(size), () => true)
          publishHostBots(hostKey, {
            bots: [makeBot('bot-1', 'Helper')],
            hideBotCreated: false
          })
          for (const s of relayHosts) {
            publishHostBots(hostBotsKey(pairedHostId, s.hostId), {
              bots: [],
              hideBotCreated: false
            })
          }
          await relayHostsFeed(client).read()

          let api: MentionBots | undefined
          function Probe() {
            api = useMobileNativeChatMentionBots(true, {
              client,
              hostKey,
              pairedHostId
            })
            return null
          }

          let renderer!: ReactTestRenderer
          const queryClient = new QueryClient()
          act(() => {
            renderer = create(
              createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(
                  HostStatusGatesContext.Provider,
                  {
                    value: {
                      hostCapabilities: [...CAPABILITIES],
                      desktopAppVersion: '1.0.0',
                      compatVerdict: { kind: 'ok' },
                      hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
                      statusPending: false,
                      statusReadable: true,
                      floatingWorkspaceEnabled: false,
                      hostInstallationId: 'inst-desktop'
                    }
                  },
                  createElement(Probe)
                )
              )
            )
          })
          await flushMicrotasks()
          io.spy('rpc', client, 'sendRequest')
          return { renderer, client, getApi: () => api }
        },
        async ({ getApi, client }) => {
          act(() => {
            getApi()?.opened(true)
          })
          await flushMicrotasks()
          expect(getApi()?.bots[0]?.purpose).toBe('Reviews changes')
          expect(
            client.requests.filter((r) => r.method === 'bots.roster' && reqExec(r.args))
          ).toHaveLength(0)
        },
        {
          n: 5,
          ceiling: { fs: 0, rpc: 1, sql: 0 },
          io,
          cleanup: ({ renderer }) => {
            catalogState.entries.length = 0
            act(() => {
              renderer.unmount()
            })
          }
        }
      )
    } finally {
      io.restore()
    }
  })

  it('coalesces cold reads, skips empty rosters, ignores 20 ticks/s, and does 0 RPCs/clones/rebuilds on warm @ open (K=5, K=50)', async () => {
    const io = countIo()
    const isEmpty = (exec: string) => Number(exec.slice('runtime:srv-'.length)) % 2 === 0
    try {
      await expectIoAtScale(
        async (size) => {
          const pairedHostId = `cross-scale-${size}`
          const hostKey = hostBotsKey(pairedHostId)
          const client = createFakeRpcClient()
          const relayHosts = makeRelayHosts(size)
          wireAutoResponses(client, relayHosts, makePairedServers(size), isEmpty)
          const extraClients = Array.from({ length: size }, (_, i) => {
            const c = createFakeRpcClient()
            wireAutoResponses(c, [], [], () => true)
            return { hostId: `peer-${size}-${i}`, client: c }
          })
          catalogState.entries.splice(
            0,
            catalogState.entries.length,
            ...makePairedCatalog(size).map((e, i) => ({ ...e, id: `peer-${size}-${i}` }))
          )
          catalogState.clients.splice(
            0,
            catalogState.clients.length,
            { hostId: pairedHostId, client },
            ...extraClients
          )
          publishHostBots(hostKey, { bots: [makeBot('bot-1', 'Helper')], hideBotCreated: false })
          await relayHostsFeed(client).read()
          const qc = new QueryClient()
          const router = retainHostEventRouter(qc, pairedHostId, client)
          client.streams[0]?.emit({ type: 'ready' })
          let api: MentionBots | undefined
          let catalog: ReadonlyMap<string, readonly PhoneBot[]> | undefined
          let matcher: ReturnType<typeof useMobileNativeChatMentionBotMenu>['nameMatches']
          let renders = 0
          let tickProp = 0
          const CatalogSpy = () => {
            catalog = useAllListedHostBots(true)
            return null
          }
          const Probe = ({ n }: { n: number }) => {
            renders += 1
            void n
            api = useMobileNativeChatMentionBots(true, { client, hostKey, pairedHostId })
            matcher = useMobileNativeChatMentionBotMenu(api).nameMatches
            return null
          }
          const tree = (n: number) =>
            wrapProbe(qc, createElement(CatalogSpy), createElement(Probe, { n }))
          let renderer!: ReactTestRenderer
          act(() => {
            renderer = create(tree(0))
          })
          await flushMicrotasks()
          act(() => api?.opened(true))
          for (let i = 0; i < Math.max(20, size * 2); i += 1) {
            await flushMicrotasks()
          }
          const nonEmpty = relayHosts.filter((h) => !isEmpty(h.hostId)).length
          const rosters = client.requests.filter(
            (r) => r.method === 'bots.roster' && reqExec(r.args)
          )
          expect(client.requests.filter((r) => r.method === 'bots.list')).toHaveLength(size)
          expect(rosters).toHaveLength(nonEmpty)
          expect(rosters.every((r) => !isEmpty(reqExec(r.args)!))).toBe(true)
          expect(api?.bots).toHaveLength(1 + nonEmpty)
          expect(api?.bots[1]?.hostLabel).toBe('Server 1')
          expect(api?.bots[1]?.purpose).toBe('Serves runtime:srv-1')
          const stateSpies = catalogState.clients.map(({ client: c }) => vi.spyOn(c, 'getState'))
          const getAllSpy = vi.spyOn(rpcCtx, 'getAllClients')
          stateSpies.forEach((s) => s.mockClear())
          getAllSpy.mockClear()
          for (let r = 0; r < 3; r += 1) {
            act(() => renderer.update(tree(++tickProp)))
          }
          expect(getAllSpy).not.toHaveBeenCalled()
          expect(stateSpies.reduce((sum, s) => sum + s.mock.calls.length, 0)).toBe(0)
          const beforeTicks = [client.requests.length, renders, api?.bots]
          await act(async () => {
            for (let tick = 0; tick < 20; tick += 1) {
              publishHostBotStatuses(hostKey, new Map([['bot-1', tick % 2 ? 'active' : 'working']]))
              publishHostBotOthersWork(hostKey, {})
              publishHostBotStatuses(
                hostBotsKey(pairedHostId, relayHosts[tick % size]!.hostId),
                new Map([[`bot-runtime:srv-${tick % size}`, 'working']])
              )
            }
            client.streams[0]!.emit({ type: 'botsChanged', kinds: ['status'] })
            client.streams[0]!.emit({
              type: 'botsChanged',
              kinds: ['workers', 'chats', 'threads', 'items', 'groups', 'access']
            })
          })
          await flushMicrotasks()
          expect([client.requests.length, renders, api?.bots]).toEqual(beforeTicks)
          act(() => api?.opened(false))
          await flushMicrotasks()
          expect(
            qc
              .getQueryCache()
              .getAll()
              .filter((q) => q.getObserversCount() > 0)
          ).toHaveLength(0)
          const closedRenders = renders
          const retainedBots = api?.bots
          stateSpies.forEach((s) => s.mockClear())
          act(() => {
            for (let u = 0; u < 3; u += 1) {
              publishHostBots(`unrelated-${size}-${u}\nlocal`, { bots: [], hideBotCreated: false })
            }
          })
          await flushMicrotasks()
          expect([
            renders,
            stateSpies.reduce((n, s) => n + s.mock.calls.length, 0),
            api?.bots
          ]).toEqual([closedRenders, 0, retainedBots])
          const base = { catalog, bots: api?.bots, matcher }
          io.spy('rpc', client, 'sendRequest')
          extraClients.forEach(({ client: c }) => io.spy('rpc', c, 'sendRequest'))
          return {
            renderer,
            router,
            qc,
            pairedHostId,
            getAllSpy,
            stateSpies,
            base,
            read: () => ({ api, catalog, matcher })
          }
        },
        async ({ base, read, pairedHostId }) => {
          for (let i = 0; i < 10; i += 1) {
            act(() => read().api?.opened(true))
            await flushMicrotasks()
            expect(read().catalog).toBe(base.catalog)
            expect(read().api?.bots).toBe(base.bots)
            expect(read().matcher).toBe(base.matcher)
            act(() => read().api?.opened(false))
            await flushMicrotasks()
          }
          // Relevant remote edit while closed reconciles immediately on reopen.
          act(() => {
            publishHostBots(hostBotsKey(pairedHostId, 'runtime:srv-1'), {
              bots: [makeBot('bot-runtime:srv-1', 'Renamed Server Bot')],
              hideBotCreated: false
            })
          })
          await flushMicrotasks()
          expect(read().api?.bots).toBe(base.bots)
          act(() => read().api?.opened(true))
          await flushMicrotasks()
          expect(read().api?.bots.some((b) => b.name === 'Renamed Server Bot')).toBe(true)
          act(() => read().api?.opened(false))
          await flushMicrotasks()
        },
        {
          n: 5,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: ({ renderer, router, qc, getAllSpy, stateSpies }) => {
            getAllSpy.mockRestore()
            stateSpies.forEach((s) => s.mockRestore())
            catalogState.entries.length = 0
            catalogState.clients.length = 0
            router.release()
            act(() => renderer.unmount())
            expect(
              qc
                .getQueryCache()
                .getAll()
                .filter((q) => q.getObserversCount() > 0)
            ).toHaveLength(0)
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
