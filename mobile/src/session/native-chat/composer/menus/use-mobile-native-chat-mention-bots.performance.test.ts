// Guards #69245: opening `@` on mobile reads only the active host's bot roster,
// without fanning out bot-listing or SOUL.md reads across paired/relayed hosts.
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ContextType } from 'react'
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
import * as hostBotStore from '../../../../bots/host-bot-store'
import { botListEpoch, hostBotsKey } from '../../../../bots/host-bots-read'
import * as mentionQueue from '../../../../bots/mobile-paired-server-mention-queue'
import * as pairedHostQuery from '../../../../bots/paired-server-host-query'
import type { PhoneBot } from '../../../../bots/host-bots-operations'
import { HostStatusGatesContext } from '../../../../components/host-connection/host-protocol-gates-context'
import type { HostCatalogEntry } from '../../../../host-catalog/host-profile'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { retainHostEventRouter } from '../../../../query/host-event-router'
import * as hostQuery from '../../../../query/host-query'
import { readHostStatusReply } from '../../../../query/host-status-query'
import { relayHostsFeed } from '../../../../worktree/execution-hosts/relay-hosts-feed'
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
  return { entries, clients, spec: 'Reviews changes' }
})

vi.mock('../../../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => catalogState.entries
}))
const rpcCtx = { getAllClients: () => catalogState.clients, subscribeAllHosts: () => () => {} }
vi.mock('../../../../transport/connection/rpc-client-context-contract', () => ({
  useOptionalRpcClientContext: () => rpcCtx
}))
vi.mock('../../../../i18n/use-mobile-translation', () => {
  const t = (_k: string, fb?: string) => fb ?? ''
  return { useMobileTranslation: () => t }
})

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

const reqExec = (a: readonly unknown[]) =>
  Boolean(a[2] && JSON.stringify(a[2]).includes('"executionHost"'))

function wireAutoResponses(
  client: FakeRpcClient,
  hosts: readonly MobileRelayHost[],
  pairedServers: readonly PairedServerListItem[],
  isEmptyServer: (exec: string) => boolean = () => false,
  onSend?: (m: string, exec: string | undefined, ok: () => void, fail: () => void) => boolean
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
      const envId = exec?.startsWith('runtime:') ? exec.slice('runtime:'.length) : undefined
      return {
        capabilities: [...CAPABILITIES],
        hostDescriptor: { installationId: envId ? `inst-${envId}` : 'inst-desktop' },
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
            specialty: exec ? `Serves ${exec}` : catalogState.spec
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
    const id = `rpc-${client.requests.length}`
    const ok = () => pending?.resolve(rpcSuccess(id, answer(method, params, exec)))
    const fail = () => pending?.resolve({ id, ok: false, error: { code: 'timeout', message: 't' } })
    if (!onSend?.(method, exec, ok, fail)) {
      ok()
    }
    return promise
  }
}

async function flushMicrotasks(n = 6): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    })
  }
}

const GATES: ContextType<typeof HostStatusGatesContext> = {
  hostCapabilities: [...CAPABILITIES],
  desktopAppVersion: '1.0.0',
  compatVerdict: { kind: 'ok' },
  hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
  statusPending: false,
  statusReadable: true,
  floatingWorkspaceEnabled: false,
  hostInstallationId: 'inst-desktop'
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
          hostBotStore.publishHostBots(hostKey, {
            bots: [makeBot('bot-1', 'Helper')],
            hideBotCreated: false
          })
          const empty = { bots: [], hideBotCreated: false }
          for (const s of relayHosts) {
            const [k, ep] = [hostBotsKey(pairedHostId, s.hostId), botListEpoch(client, s.hostId)]
            hostBotStore.publishHostBots(k, empty, undefined, s.installationId, ep)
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

  it('bounds cold reads, skips unrelated/parent scans, and does 0 RPCs/rebuilds/maps on warm @ reopen (K=5, K=50)', async () => {
    const io = countIo()
    const pub = (k: string, bots: PhoneBot[], ep?: string) =>
      hostBotStore.publishHostBots(k, { bots, hideBotCreated: false }, undefined, undefined, ep)
    const isEmpty = (e: string) => Number(e.slice(12)) % 2 === 0
    const obs = (q: QueryClient) =>
      q
        .getQueryCache()
        .getAll()
        .filter((x) => x.getObserversCount() > 0).length
    const [QP, GP, h] = [QueryClientProvider, HostStatusGatesContext.Provider, createElement]
    try {
      await expectIoAtScale(
        async (size) => {
          catalogState.spec = 'Reviews changes'
          const pid = `cross-scale-${size}`
          const hostKey = hostBotsKey(pid)
          const mk = () =>
            createFakeRpcClient({ getLastConnectedAt: () => 1000, getGeneration: () => 1 })
          const held: { k: string; run: () => void }[] = []
          let [inFlight, peak, hold, failAct] = [0, 0, false, true]
          const onSend = (m: string, exec: string | undefined, ok: () => void, err: () => void) => {
            if (!hold || m === MOBILE_RELAY_HOSTS_LIST_METHOD) {
              return false
            }
            const actList = m === 'bots.list' && !exec
            const done = actList && failAct ? ((failAct = false), err) : ok
            return (
              (peak = Math.max(peak, ++inFlight)),
              held.push({ k: actList ? 'act' : m, run: () => (--inFlight, done()) }),
              true
            )
          }
          const client = mk()
          const relays = makeRelayHosts(size)
          wireAutoResponses(client, relays, makePairedServers(size), isEmpty, onSend)
          const extras = Array.from({ length: size }, (_, i) => {
            const c = mk()
            wireAutoResponses(c, [], [], () => true, onSend)
            return { hostId: `peer-${size}-${i}`, client: c }
          })
          catalogState.entries = makePairedCatalog(size).map((e, i) => ({
            ...e,
            id: `peer-${size}-${i}`
          }))
          catalogState.clients = [{ hostId: pid, client }, ...extras]
          await (size === 50 ? readHostStatusReply(client) : Promise.resolve())
          await relayHostsFeed(client).read()
          hold = true
          const optSpy = vi.spyOn(hostQuery, 'hostQueryOptions')
          const qc = new QueryClient()
          const router = retainHostEventRouter(qc, pid, client)
          let api: MentionBots | undefined
          let [renders, tick] = [0, 0]
          const Probe = (_p: { n: number }) => (
            (renders += 1),
            (api = useMobileNativeChatMentionBots(true, { client, hostKey, pairedHostId: pid })),
            null
          )
          const tree = (n: number) =>
            h(QP, { client: qc }, h(GP, { value: GATES }, h(Probe, { n })))
          let renderer!: ReactTestRenderer
          act(() => void (renderer = create(tree(0))))
          const open = async (o: boolean) => (act(() => api?.opened(o)), await flushMicrotasks())
          const rel = async (k?: string) => (
            act(() => held.splice(k ? held.findIndex((x) => x.k === k) : 0, 1)[0]!.run()),
            await flushMicrotasks(2)
          )
          const drain = async () => {
            for (let i = 0; held.length && i < size * 14; i++) {
              await rel()
            }
            await flushMicrotasks()
          }
          const cnt = (m: string, ex?: boolean) =>
            client.requests.filter((r) => r.method === m && (ex == null || reqExec(r.args) === ex))
              .length
          await open(true)
          await (size === 5 ? rel() : undefined)
          expect([peak, inFlight]).toEqual([4, 4])
          await rel('act')
          expect([peak, inFlight, cnt('bots.list', false)]).toEqual([4, 4, 1])
          await open(false)
          await open(true)
          expect([peak, inFlight, cnt('bots.list', false)]).toEqual([4, 4, 1])
          await rel('pairedServerAsks.servers')
          expect([peak, inFlight, cnt('bots.list', false)]).toEqual([4, 4, 2])
          await drain()
          hold = false
          const keys = new Set(optSpy.mock.results.map((r) => JSON.stringify(r.value.queryKey)))
          expect([optSpy.mock.calls.length, keys.size]).toEqual(size === 5 ? [14, 14] : [127, 127])
          const ne = relays.filter((r) => !isEmpty(r.hostId)).length
          const b = api?.bots
          const cold = [peak, cnt('bots.list'), cnt('bots.roster', true), b?.length]
          expect(cold).toEqual([4, size + 2, ne, 1 + ne])
          const top = [b?.[0]?.id, b?.[0]?.purpose, b?.[1]?.purpose]
          expect(top).toEqual(['bot-1', 'Reviews changes', 'Serves runtime:srv-1'])
          const qk = ['orca', pid, hostBotStore.BOT_PURPOSES_FAMILY, { exec: 'local' }]
          const invP = async (s: string) => (
            (catalogState.spec = s),
            await act(() => qc.invalidateQueries({ queryKey: qk })),
            await flushMicrotasks()
          )
          const ar0 = cnt('bots.roster', false)
          await invP('Updated')
          expect([cnt('bots.roster', false) - ar0, api?.bots[0]?.purpose]).toEqual([1, 'Updated'])
          const stSpies = catalogState.clients.map(({ client: c }) => vi.spyOn(c, 'getState'))
          const allSpy = vi.spyOn(rpcCtx, 'getAllClients')
          const ls = vi.spyOn(hostBotStore, 'readListedHostBotsForSource')
          const stN = () => stSpies.reduce((n, s) => n + s.mock.calls.length, 0)
          ;[allSpy, ls, ...stSpies].forEach((s) => s.mockClear())
          ;[1, 2, 3].forEach(() => act(() => renderer.update(tree(++tick))))
          expect([allSpy.mock.calls.length, stN(), ls.mock.calls.length]).toEqual([0, 0, 0])
          const ep1 = botListEpoch(client, 'runtime:srv-1')
          const pubA = (k: string, r: PhoneBot[]) => (act(() => pub(k, r, ep1)), flushMicrotasks())
          const r0 = renders
          await pubA(`unrel-open-${size}\nlocal`, [])
          expect([renders, ls.mock.calls.length]).toEqual([r0, 0])
          const srv1 = hostBotsKey(pid, 'runtime:srv-1')
          await pubA(srv1, [makeBot('bot-runtime:srv-1', 'Live')])
          const has = (n: string) => api?.bots.some((x) => x.name === n)
          expect([ls.mock.calls.length, has('Live')]).toEqual([1, true])
          await open(false)
          expect(obs(qc)).toBe(0)
          const closedSnap = [renders, 0, api?.bots]
          stSpies.forEach((s) => s.mockClear())
          act(() => [0, 1, 2].forEach((u) => pub(`unrelated-${size}-${u}\nlocal`, [])))
          await flushMicrotasks()
          expect([renders, stN(), api?.bots]).toEqual(closedSnap)
          const base = api?.bots
          ;[client, ...extras.map((e) => e.client)].forEach((c) => io.spy('rpc', c, 'sendRequest'))
          const done = () => (
            [optSpy, allSpy, ls, ...stSpies].forEach((s) => s.mockRestore()),
            (catalogState.entries.length = catalogState.clients.length = 0),
            router.release(),
            act(() => renderer.unmount()),
            expect(obs(qc)).toBe(0)
          )
          return { open, done, srv1, ls, base, pubA, has, invP, bots: () => api?.bots }
        },
        async ({ open, base, bots, srv1, ls, pubA, has, invP }) => {
          const spies = [
            vi.spyOn(pairedHostQuery, 'buildRelayedServerTargets'),
            vi.spyOn(pairedHostQuery, 'buildPairingTargets'),
            vi.spyOn(pairedHostQuery, 'resolveMobileCrossHostSources'),
            vi.spyOn(mentionQueue, 'projectRemoteMentionBots'),
            vi.spyOn(hostQuery, 'hostObserverOptions'),
            ls
          ]
          await open(true)
          await open(false)
          spies.forEach((s) => s.mockClear())
          const OrigMap = globalThis.Map
          let maps = 0
          globalThis.Map = new Proxy(OrigMap, {
            construct(t, a, nt) {
              const f = new Error('trace').stack?.split('\n')[2] ?? ''
              maps += Number(f.includes('/mobile/src/') && !f.includes('.test.'))
              return Reflect.construct(t, a, nt)
            }
          })
          try {
            for (let i = 0; i < 10; i += 1) {
              await open(true)
              expect(bots()).toBe(base)
              await open(false)
            }
          } finally {
            globalThis.Map = OrigMap
          }
          expect([...spies.map((s) => s.mock.calls.length), maps]).toEqual([0, 0, 0, 0, 0, 0, 0])
          spies.slice(0, 5).forEach((s) => s.mockRestore())
          await pubA(srv1, [makeBot('bot-runtime:srv-1', 'Renamed')])
          expect(bots()).toBe(base)
          await open(true)
          expect(has('Renamed')).toBe(true)
          await open(false)
          await invP('Closed')
        },
        { n: 5, ceiling: { fs: 0, rpc: 0, sql: 0 }, io, cleanup: ({ done }) => done() }
      )
    } finally {
      io.restore()
    }
  })
})
