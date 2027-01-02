import { QueryClient } from '@tanstack/react-query'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../host-catalog/host-store', () => ({ loadHostCatalog: vi.fn(async () => []) }))
// The page build, where the sidebar's own kept listings have no store.
vi.mock('./kept-server-bot-store', async () => await import('./kept-server-bot-store.web'))

import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { createScopedBotLookup } from '#shared/bots/chats/bot-mention-targets'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../../device-store/device-store-value-codec'
import type { Translate } from '../../i18n/mobile-i18n'
import { NO_APP_FACTS } from '../../mobile-web-shell/bridge/app-page/bridge-app-page'
import * as pageComputers from '../../mobile-web-shell/bridge/app-page/page-computers'
import { publishPageHostProfile } from '../../mobile-web-shell/bridge/page-lifecycle/page-host-profile'
import {
  publishPageDeviceStore,
  type PageDeviceStore,
  type PageDeviceStoreRead,
  type PageDeviceStoreWriteOp
} from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryOptions } from '../../query/host-query'
import { seedConnectionHostStatus } from '../../query/host-status-query'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { homeBotsQuery } from '../../home/bots/home-bots-query'
import { forgetHostBots, readListedHostBots } from '../core/host-bot-store'
import { hostBotsKey, readHostBots } from '../core/host-bots-read'
import { listingOptions } from '../host-bot-listing-query'
import { readSharedAgentBot } from '../shared-agents/shared-agent-bot-read'
import {
  keepMentionBotListing,
  mentionListingStoreKey,
  readKeptMentionBotListings
} from './kept-mention-bot-listings'
import { forgetKeptBots, setKeptBotsRevoked } from './kept-server-bot-listings'
import { mobilePairedServerHostStore } from './paired-server-host-query'
import { useMobileCrossHostMentions } from './use-mobile-cross-host-mentions'

const t: Translate = (_k, fb) => fb
const [MAC_EXEC, MAC_KEY] = [
  'runtime:env-mac' as const,
  hostBotsKey('host-linux', 'runtime:env-mac')
]
const MAC_STORE_KEY = mentionListingStoreKey(MAC_EXEC)
const LINUX_PROFILE = { id: 'host-linux', name: 'Linux', endpoint: '', lastConnected: 0 }
type Look = { avatar?: string; avatarColor?: string; avatarOutfit?: string; paused?: boolean }
const testBot = (id: string, name: string, look: Look = {}) => makeTestBot({ id, name, ...look })
const row = (id: string, name: string, { paused, ...look }: Look = {}) => [
  id,
  name,
  paused ?? false,
  look.avatar ?? null,
  look.avatarColor ?? null,
  look.avatarOutfit ?? null
]
const rec = (bots: unknown[], installationId = 'inst-env-mac') => ({ installationId, bots })
const relay = (env: string, label: string, opts?: Partial<MobileRelayHost>): MobileRelayHost => ({
  hostId: `runtime:${env}`,
  label,
  health: opts?.relay === 'ready' ? 'available' : 'disconnected',
  relay: 'unavailable',
  installationId: `inst-${env}`,
  ...opts
})
const macRelay = (opts?: Partial<MobileRelayHost>) => relay('env-mac', 'Brennan Mac', opts)
const encM = (bots: unknown[], inst?: string) => encodeDeviceStoreValue(rec(bots, inst), 0)
const readMac = (hostId = 'host-linux') =>
  readKeptMentionBotListings(hostId, [{ exec: MAC_EXEC, installationId: 'inst-env-mac' }])
const keepMac = (bots: Parameters<typeof keepMentionBotListing>[3], hostId = 'host-linux') =>
  keepMentionBotListing(hostId, MAC_EXEC, 'inst-env-mac', bots)

function makeMemoryPageStore(opts?: { available?: () => boolean }) {
  const rows = new Map<string, string>()
  const [readCalls, writeCalls]: [string[][], PageDeviceStoreWriteOp[][]] = [[], []]
  let readGate: (() => Promise<PageDeviceStoreRead | null>) | null = null
  let writeGate: (() => Promise<void>) | null = null
  let [failReads, failWrites] = [false, false]
  const store: PageDeviceStore = {
    available: () => opts?.available?.() ?? true,
    async read(_t, keys) {
      readCalls.push([...keys])
      if (!store.available() || failReads) {
        return { status: 'unavailable' }
      }
      const snapshot = keys.map((k) => rows.get(k) ?? null)
      const fn = readGate
      readGate = null
      return (await fn?.()) ?? { status: 'ok', values: snapshot }
    },
    async write(_t, ops) {
      writeCalls.push([...ops])
      const fn = writeGate
      writeGate = null
      await fn?.()
      const unavail = !store.available() || failWrites
      if (unavail || ops.some((op) => !op.key)) {
        return { written: false, refusal: unavail ? 'unavailable' : 'bad-key' }
      }
      ops.forEach((o) => void (o.value === null ? rows.delete(o.key) : rows.set(o.key, o.value)))
      return { written: true }
    }
  }
  const hold = <T>(set: (fn: () => Promise<T>) => void, val: T) => {
    let release!: () => void
    set(() => new Promise((r) => void (release = () => r(val))))
    return () => release()
  }
  return {
    store,
    rows,
    readCalls,
    writeCalls,
    holdNextRead: () => hold((fn) => void (readGate = fn), null),
    holdNextWrite: () => hold((fn) => void (writeGate = fn), undefined),
    setFailReads: (v: boolean) => void (failReads = v),
    setFailWrites: (v: boolean) => void (failWrites = v)
  }
}

function makeLinuxRpc(opts: {
  relays: () => MobileRelayHost[] | Promise<MobileRelayHost[]>
  botsReply?: (exec?: string) => { botsEnabled: boolean; bots: unknown[] }
  /** What the server answers `status.get` with instead of its own. */
  macStatus?: RpcResponse
}) {
  const methods: string[] = []
  let [state, generation]: [ConnectionState, number] = ['connected', 1]
  const client = createFakeRpcClient({
    getLastConnectedAt: () => 1_700_000_000_000,
    getGeneration: () => generation
  })
  const linuxStatus = {
    capabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
    hostDescriptor: { installationId: 'inst-linux' }
  }
  const rawPush = client.pushState
  client.getState = () => state
  client.pushState = (next) => {
    void (next === 'connected' && state !== 'connected' && (generation += 1))
    state = next
    void (next === 'connected' && seedConnectionHostStatus(client, linuxStatus))
    rawPush(next)
  }
  client.sendRequest = async (method, _params, options?: SendRequestOptions) => {
    methods.push(method)
    const exec =
      typeof options?.envelope?.executionHost === 'string'
        ? options.envelope.executionHost
        : undefined
    if (method === 'mobileRelay.hosts.list') {
      return rpcSuccess(method, { hosts: await opts.relays() })
    }
    if (method === 'status.get') {
      const env = exec?.startsWith('runtime:') ? exec.slice(8) : null
      if (env && opts.macStatus) {
        return opts.macStatus
      }
      return rpcSuccess(
        method,
        env
          ? {
              machineName: env === 'env-mac' ? 'Brennan Mac' : env,
              capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
              hostDescriptor: { installationId: `inst-${env}` }
            }
          : linuxStatus
      )
    }
    if (method === 'bots.list' || method === 'bots.roster') {
      return rpcSuccess(
        method,
        method === 'bots.list'
          ? (opts.botsReply?.(exec) ?? { botsEnabled: true, bots: [] })
          : { bots: [] }
      )
    }
    if (method === 'worktree.lineageList') {
      return rpcSuccess(method, { lineage: {}, workspaceLineage: {} })
    }
    throw new Error(`unexpected rpc: ${method}`)
  }
  seedConnectionHostStatus(client, linuxStatus)
  return { client, methods }
}

const flushAct = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
  }
}
const reconnect = async (client: ReturnType<typeof makeLinuxRpc>['client']) => {
  await act(async () => void (client.pushState('disconnected'), client.pushState('connected')))
  await flushAct()
}

async function mountMentions(init: {
  client: RpcClient
  open?: boolean
  pairedHostId?: string
  hostKey?: string
  /** As on a host's own page, which keeps its computer's capabilities through a lost connection. */
  gates?: HostStatusGates
}) {
  let latest!: ReturnType<typeof useMobileCrossHostMentions>
  let cur = {
    open: init.open ?? true,
    client: init.client,
    pairedHostId: init.pairedHostId ?? 'host-linux',
    hostKey: init.hostKey ?? hostBotsKey(init.pairedHostId ?? 'host-linux')
  }
  function Harness(props: typeof cur) {
    latest = useMobileCrossHostMentions({ ...props, enabled: true, t })
    return null
  }
  let root!: ReturnType<typeof create>
  const view = () =>
    createElement(
      HostStatusGatesContext.Provider,
      { value: init.gates ?? null },
      createElement(Harness, cur)
    )
  await act(async () => void (root = create(view())))
  await flushAct()
  return {
    latest: () => latest,
    update: async (patch: Partial<typeof cur>) => {
      cur = { ...cur, ...patch }
      await act(async () => void root.update(view()))
      await flushAct()
    },
    unmount: async () => (await act(async () => void root.unmount()), await flushAct())
  }
}

const mountOfflineMac = (host = macRelay()) =>
  mountMentions({ client: makeLinuxRpc({ relays: () => [host] }).client })
const resetHost = (hostId = 'host-linux') => (
  forgetHostBots(hostId),
  forgetKeptBots(hostId),
  mobilePairedServerHostStore.prune(new Set())
)
const offlineIds = async (host = macRelay()) => {
  const m = await mountOfflineMac(host)
  const ids = m.latest().bots.map((b) => b.id)
  await m.unmount()
  return ids
}
const offRow = (id: string, name: string, avatar: object, paused = false) => ({
  key: `${MAC_KEY}\0${id}`,
  id,
  name,
  paused,
  avatar,
  own: false,
  server: 'env-mac',
  hostLabel: 'Brennan Mac',
  hostOffline: true
})

// Each screen's own read of every server's bots, as it runs when that screen is shown.
const readers = {
  Home: async (client: RpcClient) => {
    await new QueryClient().fetchQuery(
      hostQueryOptions(
        homeBotsQuery,
        client,
        'host-linux',
        { exec: LOCAL_EXECUTION_HOST_ID },
        NO_HOST_LIST_INPUT
      )
    )
  },
  sidebar: async (client: RpcClient) => {
    for (const host of (await relayHostsFeed(client).readAll()) ?? []) {
      const scoped = scopeRpcClientToExecutionHost(client, host.hostId)
      const key = hostBotsKey('host-linux', host.hostId)
      const target = { ...host, hostLabel: host.label, client: scoped, key }
      await new QueryClient().fetchQuery(listingOptions(client, 'host-linux', target, true))
    }
  },
  'server page': async (client: RpcClient) => {
    await relayHostsFeed(client).readAll()
    await readHostBots(scopeRpcClientToExecutionHost(client, MAC_EXEC), MAC_KEY)
  },
  '@': async (client: RpcClient) => (await mountMentions({ client })).unmount()
}

describe('bots a paired server last listed, kept for @', () => {
  let mem: ReturnType<typeof makeMemoryPageStore>
  const storedMac = () => decodeDeviceStoreValue(mem.rows.get(MAC_STORE_KEY) ?? '')
  const rw = () => [mem.readCalls.length, mem.writeCalls.length]
  const clr = () => void ((mem.readCalls.length = 0), (mem.writeCalls.length = 0))
  const seedMac = (inst?: string) =>
    mem.rows.set(MAC_STORE_KEY, encM([row('bot-devex', 'Devex')], inst))
  const onlineMac = (bots: () => unknown[], opts?: Partial<Parameters<typeof makeLinuxRpc>[0]>) =>
    makeLinuxRpc({
      relays: () => [macRelay({ relay: 'ready' })],
      botsReply: () => ({ botsEnabled: true, bots: bots() }),
      ...opts
    })

  beforeEach(() => {
    mem = makeMemoryPageStore()
    void (publishPageHostProfile(LINUX_PROFILE), publishPageDeviceStore(mem.store))
    void (resetHost('host-linux'), resetHost('host-other'))
  })

  afterEach(() => {
    void (setKeptBotsRevoked('host-linux', false), resetHost('host-linux'), resetHost('host-other'))
    void (publishPageDeviceStore(null), publishPageHostProfile(null))
  })

  it.each(['Home', 'sidebar', 'server page', '@'] as const)(
    'offers what %s alone last read after a restart, with pictures, asking the server nothing',
    async (screen) => {
      const fox = { avatar: 'mascot:B1', avatarColor: '#aabbcc', avatarOutfit: 'from-a-newer-orca' }
      const online = onlineMac(() => [
        testBot('fox', 'Fox', fox),
        testBot('photo', 'Photo', { avatar: 'upload:v1' }),
        testBot('moon', 'Moon', { avatar: '🌙', paused: true })
      ])
      void (await readers[screen](online.client), await flushAct())
      const saved = [
        row('fox', 'Fox', fox),
        row('photo', 'Photo'),
        row('moon', 'Moon', { avatar: '🌙', paused: true })
      ]
      expect([storedMac(), [...mem.rows.keys()]]).toEqual([rec(saved), [MAC_STORE_KEY]])

      for (const host of [macRelay(), macRelay({ stoppedOnDesktop: true })]) {
        void (resetHost(), clr())
        const offline = makeLinuxRpc({ relays: () => [host] })
        const m = await mountMentions({ client: offline.client })
        expect(m.latest().bots).toEqual([
          offRow('fox', 'Fox', { kind: 'mascot', id: 'B1', color: '#aabbcc' }),
          offRow('photo', 'Photo', { kind: 'text', text: 'P' }),
          offRow('moon', 'Moon', { kind: 'text', text: '🌙' }, true)
        ])
        const lookup = createScopedBotLookup(new Map(), m.latest().slices)
        expect(lookup('fox', 'env-mac')?.hostOffline).toBe(true)
        expect([rw(), offline.methods]).toEqual([[1, 0], ['mobileRelay.hosts.list']])
        expect(readListedHostBots(MAC_KEY)).toEqual([])
        await m.unmount()
      }
    }
  )

  it('keeps the saved list through partial, unproven and shared-agent reads, and a store that fails', async () => {
    const [devex, renamed] = [testBot('bot-devex', 'Devex'), testBot('bot-devex', 'Renamed')]
    const status = (installationId?: string, runtimeId = 'runtime-a') => ({
      ...rpcSuccess('status.get', {
        capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
        hostDescriptor: installationId ? { installationId } : undefined
      }),
      _meta: { runtimeId }
    })
    for (const [name, rpc] of [
      ['partial', onlineMac(() => [renamed, { invalid: true }])],
      ['another installation', onlineMac(() => [renamed], { macStatus: status('inst-new') })],
      ['no installation', onlineMac(() => [renamed], { macStatus: status() })],
      [
        'status and list from two processes',
        onlineMac(() => [renamed], { macStatus: status('inst-env-mac', 'runtime-b') })
      ]
    ] as const) {
      for (const screen of ['Home', 'sidebar', '@'] as const) {
        void (resetHost(), seedMac(), clr())
        void (await readers[screen](rpc.client).catch(() => {}), await flushAct())
        expect([storedMac(), rw()], `${name}: ${screen}`).toEqual([
          rec([row('bot-devex', 'Devex')]),
          [screen === '@' ? mem.readCalls.length : 0, 0]
        ])
      }
    }

    const shared = onlineMac(() => [devex], { relays: () => [] })
    await relayHostsFeed(shared.client).readAll()
    const view = { environmentId: 'env-shared', botId: 'bot-devex' }
    expect((await readSharedAgentBot(shared.client, 'host-linux', view))?.name).toBe('Devex')
    await flushAct()
    expect([...mem.rows.keys()]).toEqual([MAC_STORE_KEY])

    // A refused save never fails the read, and the next one saves.
    for (const fail of [mem.setFailReads, mem.setFailWrites]) {
      void (resetHost(), seedMac(), fail(true))
      const rpc = onlineMac(() => [renamed])
      void (await readers.Home(rpc.client), await flushAct())
      expect(readListedHostBots(MAC_KEY).map((b) => b.name)).toEqual(['Renamed'])
      expect(storedMac()).toEqual(rec([row('bot-devex', 'Devex')]))
      void (fail(false), await readers.Home(rpc.client), await flushAct())
      expect(storedMac()).toEqual(rec([row('bot-devex', 'Renamed')]))
    }
    // Bots switched off is a complete, empty list.
    const off = onlineMac(() => [], { botsReply: () => ({ botsEnabled: false, bots: [devex] }) })
    void (await readers.Home(off.client), await flushAct())
    expect(storedMac()).toEqual(rec([]))
  })

  // Each screen is its own copy of the code over the phone's one store; the native sidebar stays in view beside a page.
  const openScreen = async (native: boolean) => {
    vi.resetModules()
    const phone = {
      read: (_id: string, ...a: Parameters<typeof mem.store.read>) => mem.store.read(...a),
      write: (_id: string, ...a: Parameters<typeof mem.store.write>) => mem.store.write(...a)
    }
    vi.doMock('./kept-server-bot-store', () => ({
      keptServerBotStore: async () => (native ? phone : null)
    }))
    const own = await import('./kept-mention-bot-listings')
    if (!native) {
      const profile = await import('../../mobile-web-shell/bridge/page-lifecycle/page-host-profile')
      const store = await import('../../mobile-web-shell/bridge/page-storage/page-device-store')
      void (profile.publishPageHostProfile(LINUX_PROFILE), store.publishPageDeviceStore(mem.store))
    }
    return async (bots: Parameters<typeof keepMac>[0]) => {
      own.keepMentionBotListing('host-linux', MAC_EXEC, 'inst-env-mac', bots)
      await flushAct()
    }
  }

  it.each([
    ['a chat page', false, 'the docked sidebar', true],
    ['the docked sidebar', true, 'a chat page', false],
    ['Home', false, 'a chat page', false]
  ])(
    'leaves no deleted bot and loses no new one when %s (native %s) reads last, after %s (native %s)',
    async (_last, lastNative, _between, betweenNative) => {
      const [devex, fox] = [testBot('bot-devex', 'Devex'), testBot('fox', 'Fox')]
      const [last, between] = [await openScreen(lastNative), await openScreen(betweenNative)]
      for (const [now, stale] of [
        [[], [devex]],
        [[devex, fox], [devex]]
      ]) {
        void (await last(now), await between(stale), await last(now), resetHost())
        expect(await offlineIds()).toEqual(now.map((b) => b.id))
      }
    }
  )

  it('offers the saved list of a server listed as ready that does not answer, until it does', async () => {
    let hosts = [macRelay({ relay: 'ready' })]
    const rpc = onlineMac(() => [testBot('bot-live', 'Live')], { relays: () => hosts })
    const answer = rpc.client.sendRequest
    let down = true
    rpc.client.sendRequest = async (method, params, options) => {
      if (down && method === 'status.get' && options?.envelope?.executionHost === MAC_EXEC) {
        throw new Error('no answer')
      }
      return answer(method, params, options)
    }
    void (seedMac(), clr())
    const gates: HostStatusGates = {
      hostCapabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
      floatingWorkspaceEnabled: false,
      desktopAppVersion: null,
      compatVerdict: { kind: 'ok' },
      hostProtocolWindow: {},
      statusPending: false,
      statusReadable: true
    }
    const m = await mountMentions({ client: rpc.client, gates })
    const shown = () => m.latest().bots.map((b) => [b.id, b.hostOffline])
    expect([shown(), rw()]).toEqual([[['bot-devex', true]], [1, 0]])
    void (await reconnect(rpc.client))
    expect(shown()).toEqual([['bot-devex', true]])
    // The phone losing its computer leaves them; a server removed, paired anew or needing an update loses them.
    for (const gone of [
      [],
      [macRelay({ relay: 'ready', installationId: 'inst-new' })],
      [macRelay({ relay: 'update-needed' })]
    ]) {
      await act(async () => void rpc.client.pushState('disconnected'))
      await flushAct()
      expect(shown()).toEqual([['bot-devex', true]])
      void ((hosts = gone), await reconnect(rpc.client))
      expect(shown()).toEqual([])
      void ((hosts = [macRelay({ relay: 'ready' })]), await reconnect(rpc.client))
      expect(shown()).toEqual([['bot-devex', true]])
    }
    void ((down = false), await reconnect(rpc.client))
    expect(shown()).toEqual([['bot-live', false]])
    await m.unmount()
  })

  it('keeps each paired computer to its own store, on a single-computer page and the app page', async () => {
    const bot = testBot('b1', 'Bot 1')
    void (keepMac([bot]), keepMac([bot], 'host-other'), await flushAct())
    expect((await readMac())?.get(MAC_EXEC)).toMatchObject([{ id: 'b1', name: 'Bot 1' }])
    expect(await readMac('host-other')).toBeNull()

    const [linuxApp, macApp, noop] = [makeMemoryPageStore(), makeMemoryPageStore(), () => {}]
    const spy = vi.spyOn(pageComputers, 'readPageComputers').mockReturnValue({
      facts: () => NO_APP_FACTS,
      onFacts: () => noop,
      hold: noop,
      release: noop,
      clientOf: () => null,
      onClients: () => noop,
      act: async () => ({ done: false }),
      storeOf: (id) => (id === 'host-linux' ? linuxApp.store : null),
      openStore: async (id) => (id === 'host-mac' ? macApp.store : null)
    })
    try {
      void (resetHost(), keepMac([bot]), keepMac([bot], 'host-other'), await flushAct())
      expect(linuxApp.rows.has(MAC_STORE_KEY)).toBe(true)
      macApp.rows.set(MAC_STORE_KEY, encM([row('b-mac', 'Mac Bot')]))
      expect((await readMac('host-mac'))?.get(MAC_EXEC)).toMatchObject([{ id: 'b-mac' }])
      expect(await readMac('host-other')).toBeNull()
    } finally {
      void (spy.mockRestore(), forgetKeptBots('host-mac'))
    }
  })

  it('saves the newest list when one lands during a save, and drops one over the size cap', async () => {
    const release = mem.holdNextWrite()
    void (keepMac([testBot('a', 'A')]), await flushAct(), keepMac([]))
    void (release(), await flushAct())
    expect(storedMac()).toEqual(rec([]))
    keepMac(Array.from({ length: 4000 }, (_, i) => testBot(`b${i}`, `N${i}-${'x'.repeat(120)}`)))
    await flushAct()
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(false)
  })

  it('restores only a matching, readable list of a server that is merely away', async () => {
    const setRaw = (value: unknown) => () =>
      void mem.rows.set(MAC_STORE_KEY, encodeDeviceStoreValue(value, 0))
    const cases: [string, MobileRelayHost, () => void, boolean?][] = [
      ['update-needed', macRelay({ relay: 'update-needed' }), seedMac],
      ['revoked', macRelay({ installationId: undefined }), seedMac],
      ['another installation', macRelay({ installationId: 'inst-new' }), seedMac],
      ['malformed', macRelay(), setRaw('{')],
      ['malformed bot', macRelay(), setRaw(rec([['id-only']]))],
      ['failed read', macRelay(), seedMac, true]
    ]
    for (const [name, host, seed, fail] of cases) {
      void (mem.rows.clear(), mem.setFailReads(fail === true), seed(), resetHost(), clr())
      expect([await offlineIds(host), mem.writeCalls.length], name).toEqual([[], 0])
    }
    mem.setFailReads(false)
    // Losing and regaining that state while staying away restores again.
    void (seedMac(), resetHost())
    let host = macRelay()
    const rpc = makeLinuxRpc({ relays: () => [host] })
    const m = await mountMentions({ client: rpc.client })
    for (const [relayState, shown] of [
      ['unavailable', 1],
      ['update-needed', 0],
      ['unavailable', 1]
    ] as const) {
      void ((host = macRelay({ relay: relayState })), await reconnect(rpc.client))
      expect(m.latest().bots, relayState).toHaveLength(shown)
    }
    await m.unmount()
  })

  it('drops restored bots on revocation, and a late restore after a live answer, close or switch', async () => {
    const revoke = (v: boolean) => setKeptBotsRevoked('host-linux', v)
    for (const authFail of [false, true]) {
      void (seedMac(), resetHost())
      const rpc = makeLinuxRpc({ relays: () => [macRelay()] })
      const m = await mountMentions({ client: rpc.client })
      expect(m.latest().bots).toHaveLength(1)
      await m.update({ open: false })
      await act(async () => void (authFail && rpc.client.pushState('auth-failed'), revoke(true)))
      expect(m.latest().bots).toEqual([])
      await m.update({ open: true })
      expect(m.latest().bots).toEqual([])
      void (revoke(false), await m.unmount())
    }

    void (seedMac(), resetHost())
    let host = macRelay()
    const race = onlineMac(() => [testBot('bot-live', 'Live')], { relays: () => [host] })
    const releaseRead = mem.holdNextRead()
    const mRace = await mountMentions({ client: race.client })
    void ((host = macRelay({ relay: 'ready' })), await reconnect(race.client))
    void (releaseRead(), await flushAct())
    expect(mRace.latest().bots.map((b) => [b.id, b.hostOffline])).toEqual([['bot-live', false]])
    await mRace.unmount()

    const other = {
      client: makeLinuxRpc({ relays: () => [] }).client,
      pairedHostId: 'host-other',
      hostKey: hostBotsKey('host-other')
    }
    for (const change of [{ open: false }, other]) {
      void (seedMac(), resetHost())
      const release = mem.holdNextRead()
      const m = await mountOfflineMac()
      void (await m.update(change), release(), await flushAct())
      expect(m.latest().bots).toEqual([])
      await m.unmount()
    }
  })

  it.each([10, 100])(
    'compares %i servers in one read per refresh, and writes only changed rows',
    async (count) => {
      const hosts = (ready: boolean) =>
        Array.from({ length: count }, (_, i) =>
          relay(`env-${i}`, `Host ${i}`, ready ? { relay: 'ready' } : {})
        )
      const bots = new Map<string, ReturnType<typeof testBot>>(
        hosts(true).map((h, i) => [h.hostId, testBot(`bot-${i}`, `Bot ${i}`)])
      )
      const online = makeLinuxRpc({
        relays: () => hosts(true),
        botsReply: (exec) => ({ botsEnabled: true, bots: [bots.get(exec ?? '')] })
      })
      const execs = [...bots.keys()]
      const changed = mentionListingStoreKey('runtime:env-3')
      // Rows per read, then the keys of each write.
      const home = async () => {
        void (clr(), await readers.Home(online.client), await flushAct())
        return [
          mem.readCalls.map((keys) => keys.length),
          mem.writeCalls.map((ops) => ops.map((op) => op.key))
        ]
      }
      expect(await home()).toEqual([[count], [execs.map(mentionListingStoreKey)]])
      expect(await home()).toEqual([[count], []])
      // A phone that refuses the save is asked again by the next refresh, never in a loop.
      void (bots.set('runtime:env-3', testBot('bot-3', 'Renamed')), mem.setFailWrites(true))
      expect(await home()).toEqual([[count], [[changed]]])
      mem.setFailWrites(false)
      expect(await home()).toEqual([[count], [[changed]]])
      expect(await home()).toEqual([[count], []])
      // Lists that land one by one during a read share the next one, each server's newest list only.
      const releaseRead = (clr(), mem.holdNextRead())
      for (const name of ['Older', 'Renamed']) {
        for (const [exec, bot] of bots) {
          const list = [exec === 'runtime:env-3' ? testBot('bot-3', name) : bot]
          keepMentionBotListing('host-linux', exec, `inst-${exec.slice(8)}`, list)
          await flushAct()
        }
      }
      void (releaseRead(), await flushAct())
      expect([mem.readCalls.map((keys) => keys.length), mem.writeCalls]).toEqual([[1, count], []])

      // Away: nothing while `@` is closed, one batched read on open, none on reopening or reconnecting during it.
      void (resetHost(), clr())
      const offline = makeLinuxRpc({ relays: () => hosts(false) })
      const release = mem.holdNextRead()
      const m = await mountMentions({ client: offline.client, open: false })
      expect([rw(), offline.methods]).toEqual([[0, 0], []])
      void (await m.update({ open: true }), await reconnect(offline.client))
      void (release(), await flushAct())
      for (let i = 0; i < 3; i++) {
        void (await m.update({ open: false }), await m.update({ open: true }))
      }
      expect([m.latest().bots.length, rw(), mem.readCalls[0]?.length]).toEqual([
        count,
        [1, 0],
        count
      ])
      await m.unmount()
    }
  )
})
