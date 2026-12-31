import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DeviceStoreValueCodec from '../../device-store/device-store-value-codec'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../host-catalog/host-store', () => ({ loadHostCatalog: vi.fn(async () => []) }))
// Match web-shell behavior where kept-server-bot-store.web.ts returns null (Home/sidebar unchanged).
vi.mock('./kept-server-bot-store', async () => await import('./kept-server-bot-store.web'))

const encCount = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../device-store/device-store-value-codec', async (orig) => {
  const m = await orig<typeof DeviceStoreValueCodec>()
  return {
    ...m,
    encodeDeviceStoreValue: (v: unknown, l?: Parameters<typeof m.encodeDeviceStoreValue>[1]) => (
      (encCount.n += 1),
      m.encodeDeviceStoreValue(v, l)
    )
  }
})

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
import { seedConnectionHostStatus } from '../../query/host-status-query'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import {
  forgetHostBots,
  listedHostBotsMeta,
  publishHostBots,
  readListedHostBots
} from '../core/host-bot-store'
import { phoneBotSchema } from '../core/host-bots-operations'
import { botClientId, botListEpoch, hostBotsKey } from '../core/host-bots-read'
import {
  keepMentionBotListing,
  mentionListingStoreKey,
  readKeptMentionBotListings,
  reconcileMentionListingsWithRelayHosts
} from './kept-mention-bot-listings'
import { forgetKeptBots, setKeptBotsRevoked } from './kept-server-bot-listings'
import { keptServerBotStore as webKeptServerBotStore } from './kept-server-bot-store.web'
import { buildRelayedServerTargets, mobilePairedServerHostStore } from './paired-server-host-query'
import { useMobileCrossHostMentions } from './use-mobile-cross-host-mentions'

const t: Translate = (_k, fb) => fb
const [MAC_EXEC, MAC_KEY] = [
  'runtime:env-mac' as const,
  hostBotsKey('host-linux', 'runtime:env-mac')
]
const [MAC_STORE_KEY, MAC_SERVER_KEY] = [
  mentionListingStoreKey(MAC_EXEC),
  `bots.serverListing.v1|${MAC_EXEC}`
]
const LINUX_PROFILE = { id: 'host-linux', name: 'Linux', endpoint: '', lastConnected: 0 }
const B = (id: string, name: string, paused = false) => ({ id, name, paused })
const rec = (bots: readonly ReturnType<typeof B>[], installationId = 'inst-env-mac') => ({
  v: 1,
  installationId,
  bots
})
const testBot = (
  id: string,
  name: string,
  extra?: Partial<{ paused: boolean; avatar: string | null }>
) => phoneBotSchema.parse(makeTestBot({ id, name, ...extra }))
const relay = (env: string, label: string, opts?: Partial<MobileRelayHost>): MobileRelayHost => ({
  hostId: `runtime:${env}`,
  label,
  health: opts?.relay === 'ready' ? 'available' : 'disconnected',
  relay: 'unavailable',
  installationId: `inst-${env}`,
  ...opts
})
const macRelay = (opts?: Partial<MobileRelayHost>) => relay('env-mac', 'Brennan Mac', opts)
const encM = (bots: readonly ReturnType<typeof B>[], inst = 'inst-env-mac') =>
  encodeDeviceStoreValue(JSON.stringify(rec(bots, inst)), 0)
const decJson = (raw: string | undefined) => JSON.parse(String(raw && decodeDeviceStoreValue(raw)))
const readMac = (hostId = 'host-linux') =>
  readKeptMentionBotListings(hostId, [{ exec: MAC_EXEC, installationId: 'inst-env-mac' }])
const keepMac = (bots: readonly ReturnType<typeof B>[], hostId = 'host-linux') =>
  keepMentionBotListing(hostId, MAC_EXEC, 'inst-env-mac', bots)
const reconcileMac = (hosts: readonly MobileRelayHost[]) =>
  reconcileMentionListingsWithRelayHosts('host-linux', hosts)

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
  rosterReply?: (exec?: string) => { bots: { id: string; specialty: string }[] }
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
          : (opts.rosterReply?.(exec) ?? { bots: [] })
      )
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
  await act(async () => void (root = create(createElement(Harness, cur))))
  await flushAct()
  return {
    latest: () => latest,
    update: async (patch: Partial<typeof cur>) => {
      cur = { ...cur, ...patch }
      await act(async () => void root.update(createElement(Harness, cur)))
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
const offRow = (id: string, name: string, text: string, paused = false) => ({
  key: `${MAC_KEY}\0${id}`,
  id,
  name,
  paused,
  avatar: { kind: 'text', text },
  own: false,
  server: 'env-mac',
  hostLabel: 'Brennan Mac',
  hostOffline: true
})

describe('durable per-server offline outbound mention listings', () => {
  let mem: ReturnType<typeof makeMemoryPageStore>
  const storedMac = () => decJson(mem.rows.get(MAC_STORE_KEY))
  const rw = () => [mem.readCalls.length, mem.writeCalls.length]
  const clr = () => void ((mem.readCalls.length = 0), (mem.writeCalls.length = 0))
  const botsOk = (bots: unknown[], botsEnabled = true) => ({ botsEnabled, bots })

  beforeEach(() => {
    mem = makeMemoryPageStore()
    void (publishPageHostProfile(LINUX_PROFILE), publishPageDeviceStore(mem.store))
    void (resetHost('host-linux'), resetHost('host-other'), (encCount.n = 0))
  })

  afterEach(() => {
    void (setKeptBotsRevoked('host-linux', false), resetHost('host-linux'), resetHost('host-other'))
    void (publishPageDeviceStore(null), publishPageHostProfile(null))
  })

  it('leaves kept-server-bot-store.web.ts null while partitioning mention persistence per host on single-host and app pages', async () => {
    const unavail = { status: 'unavailable', byExec: new Map() }
    expect(await webKeptServerBotStore()).toBeNull()
    void (publishPageDeviceStore(null), publishPageHostProfile(null))
    expect(await readMac()).toEqual(unavail)

    let granted = true
    const hostStore = makeMemoryPageStore({ available: () => granted })
    void (publishPageHostProfile(LINUX_PROFILE), publishPageDeviceStore(hostStore.store))
    const bot = B('b1', 'Bot 1')
    void (keepMac([bot]), keepMac([B('x', 'X')], 'host-other'))
    await flushAct()
    expect(decJson(hostStore.rows.get(MAC_STORE_KEY))).toEqual(rec([bot]))
    expect((await readMac()).byExec.get(MAC_EXEC)).toEqual([bot])
    expect(await readMac('host-other')).toEqual(unavail)
    granted = false
    expect(await readMac()).toEqual(unavail)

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
      expect(await webKeptServerBotStore()).toBeNull()
      void (
        resetHost('host-linux'),
        resetHost('host-other'),
        keepMac([bot]),
        keepMac([bot], 'host-other')
      )
      await flushAct()
      expect(linuxApp.rows.has(MAC_STORE_KEY)).toBe(true)
      macApp.rows.set(MAC_STORE_KEY, encM([B('b-mac', 'Mac Bot')]))
      expect((await readMac('host-mac')).byExec.get(MAC_EXEC)).toEqual([B('b-mac', 'Mac Bot')])
      expect(await readMac('host-other')).toEqual(unavail)
    } finally {
      void (spy.mockRestore(), forgetKeptBots('host-mac'))
    }
  })

  it('persists verified online outbound bots, survives document destroy/reopen offline dimmed & selectable, and keeps host-bot-store untouched', async () => {
    const devex = testBot('bot-devex', 'Brennan devex', { avatar: 'upload:devex.png' })
    const paused = testBot('bot-paused', 'Paused helper', { paused: true })
    const rpc1 = makeLinuxRpc({
      relays: () => [macRelay({ relay: 'ready' })],
      botsReply: () => botsOk([devex, paused]),
      rosterReply: () => ({ bots: [{ id: 'bot-devex', specialty: 'Desktop devex' }] })
    })
    const m1 = await mountMentions({ client: rpc1.client })
    expect(m1.latest().bots.map((b) => [b.id, b.paused, b.server, b.hostOffline])).toEqual([
      ['bot-devex', false, 'env-mac', false],
      ['bot-paused', true, 'env-mac', false]
    ])
    expect(mem.rows.has(MAC_SERVER_KEY)).toBe(false)
    expect(storedMac()).toEqual(
      rec([B('bot-devex', 'Brennan devex'), B('bot-paused', 'Paused helper', true)])
    )
    void (
      await m1.update({ open: false }),
      rpc1.client.pushState('disconnected'),
      await m1.unmount()
    )
    void (resetHost(), clr())
    const rpc2 = makeLinuxRpc({ relays: () => [macRelay()] })
    const m2 = await mountMentions({ client: rpc2.client })
    expect([mem.readCalls, mem.writeCalls.length, rpc2.methods]).toEqual([
      [[MAC_STORE_KEY]],
      0,
      ['mobileRelay.hosts.list']
    ])
    expect(m2.latest().bots).toEqual([
      offRow('bot-devex', 'Brennan devex', 'B'),
      offRow('bot-paused', 'Paused helper', 'P', true)
    ])
    expect(
      createScopedBotLookup(new Map(), m2.latest().slices)('bot-devex', 'env-mac')?.hostOffline
    ).toBe(true)
    expect([readListedHostBots(MAC_KEY), listedHostBotsMeta(MAC_KEY)]).toEqual([[], undefined])
    void (await m2.update({ open: false }), await m2.update({ open: true }))
    expect(rw()).toEqual([1, 0])
    await m2.unmount()
  })

  it('uses bots.mentionListing.v1 exclusively without reading bots.serverListing.v1 and keeps confirmed-empty records', async () => {
    mem.rows.set(MAC_SERVER_KEY, encodeDeviceStoreValue('{"kind":"listed"}', 0))
    expect([await offlineIds(), mem.readCalls, mem.writeCalls.length]).toEqual([
      [],
      [[MAC_STORE_KEY]],
      0
    ])

    for (const botsEnabled of [true, false]) {
      void (mem.rows.clear(), resetHost())
      const mOn = await mountMentions({
        client: makeLinuxRpc({
          relays: () => [macRelay({ relay: 'ready' })],
          botsReply: () => botsOk([], botsEnabled)
        }).client
      })
      expect([mOn.latest().bots, storedMac()]).toEqual([[], rec([])])
      void (await mOn.unmount(), resetHost(), clr())
      expect([await offlineIds(), mem.readCalls], `botsEnabled=${botsEnabled}`).toEqual([
        [],
        [[MAC_STORE_KEY]]
      ])
    }
  })

  it('persists warm complete hits, skips incomplete responses, and handles disabled/removed/revoked/re-paired/oversized', async () => {
    const [devex, renamed] = [
      testBot('bot-devex', 'Brennan devex'),
      testBot('bot-devex', 'Renamed devex')
    ]
    const warmRpc = makeLinuxRpc({ relays: () => [macRelay({ relay: 'ready' })] })
    publishHostBots(
      MAC_KEY,
      { bots: [devex], hideBotCreated: false },
      botClientId(warmRpc.client),
      'inst-env-mac',
      botListEpoch(warmRpc.client, MAC_EXEC)
    )
    const mWarm = await mountMentions({ client: warmRpc.client })
    expect([warmRpc.methods.includes('bots.list'), mem.rows.has(MAC_STORE_KEY)]).toEqual([
      false,
      true
    ])
    void (await mWarm.unmount(), resetHost())

    let relays: MobileRelayHost[] = [macRelay({ relay: 'ready' })]
    let botsReply = botsOk([renamed, { invalid: true }])
    const rpc = makeLinuxRpc({ relays: () => relays, botsReply: () => botsReply })
    const mLive = await mountMentions({ client: rpc.client })
    expect([listedHostBotsMeta(MAC_KEY)?.incomplete, storedMac()]).toEqual([
      true,
      rec([B('bot-devex', 'Brennan devex')])
    ])
    void ((botsReply = botsOk([renamed])), await reconnect(rpc.client))
    expect(storedMac()).toEqual(rec([B('bot-devex', 'Renamed devex')]))
    void ((botsReply = botsOk([renamed], false)), await reconnect(rpc.client))
    expect(storedMac()).toEqual(rec([]))
    void (await mLive.unmount(), resetHost())

    for (const nextRelays of [
      [],
      [macRelay({ installationId: undefined })],
      [macRelay({ installationId: 'inst-repaired' })]
    ]) {
      relays = [macRelay({ relay: 'ready' })]
      const rpcTr = makeLinuxRpc({ relays: () => relays, botsReply: () => botsOk([devex]) })
      const mTr = await mountMentions({ client: rpcTr.client })
      expect(mem.rows.has(MAC_STORE_KEY)).toBe(true)
      void ((relays = nextRelays), await reconnect(rpcTr.client))
      expect([mem.rows.has(MAC_STORE_KEY), mTr.latest().bots]).toEqual([false, []])
      void (await mTr.unmount(), resetHost())
    }
    void (keepMac([devex]), await flushAct())
    keepMac(Array.from({ length: 4000 }, (_, i) => B(`bot-${i}`, `N${i}-${'x'.repeat(120)}`)))
    await flushAct()
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(false)
  })

  it('dedups writes against the device store across WebViews and serializes in-flight updates (Probes C & F)', async () => {
    const a = testBot('a', 'a')
    const rpc = makeLinuxRpc({
      relays: () => [macRelay({ relay: 'ready' })],
      botsReply: () => botsOk([a])
    })
    const m = await mountMentions({ client: rpc.client })
    mem.rows.set(MAC_STORE_KEY, encM([B('a', 'a'), B('since-deleted', 'since-deleted')]))
    void (await reconnect(rpc.client), await m.unmount(), resetHost())
    expect(await offlineIds()).toEqual(['a'])

    // Probe F: empty and removal arriving during an in-flight nonempty write after a cold miss.
    for (const op of ['empty', 'remove'] as const) {
      void (mem.rows.clear(), resetHost(), await readMac())
      const release = mem.holdNextWrite()
      void (keepMac([a]), await flushAct())
      void (op === 'empty' ? keepMac([]) : reconcileMac([]))
      void (release(), await flushAct())
      expect(op === 'empty' ? storedMac() : mem.rows.has(MAC_STORE_KEY), op).toEqual(
        op === 'empty' ? rec([]) : false
      )
    }

    // Probe H & Audit #2: stale mismatch cold read must never delete a replacement installation's row.
    for (const crossView of [false, true]) {
      void (mem.rows.clear(), resetHost())
      mem.rows.set(MAC_STORE_KEY, encM([B('old', 'Old')], 'inst-old'))
      void (crossView && reconcileMac([macRelay()]))
      const releaseCold = mem.holdNextRead()
      const cold = readMac()
      await flushAct()
      if (crossView) {
        mem.rows.set(MAC_STORE_KEY, encM([B('a', 'a')], 'inst-env-mac'))
      } else {
        void (keepMac([a]), await flushAct())
      }
      void (releaseCold(), await cold, await flushAct())
      expect(storedMac(), `crossView=${crossView}`).toEqual(rec([B('a', 'a')], 'inst-env-mac'))
    }
  })

  it('ignores mismatched rows on cold read without deleting a replacement installation', async () => {
    const savedJ = rec([B('j', 'J')], 'inst-j')
    void (reconcileMac([macRelay({ installationId: 'inst-i' })]), await flushAct())
    void (mem.rows.set(MAC_STORE_KEY, encM([B('j', 'J')], 'inst-j')), clr())
    const res = await readKeptMentionBotListings('host-linux', [
      { exec: MAC_EXEC, installationId: 'inst-i' }
    ])
    await flushAct()
    expect(res).toEqual({ status: 'ok', byExec: new Map() })
    expect([storedMac(), mem.writeCalls.length]).toEqual([savedJ, 0])
    expect(await offlineIds(macRelay({ installationId: 'inst-i' }))).toEqual([])
    expect([storedMac(), mem.writeCalls.length]).toEqual([savedJ, 0])
  })

  it('enforces restore gates, revocation fence (Probes D/E), cold re-pair/revocation & retry (Probe G), and live-over-late-restore', async () => {
    const seedValid = (inst = 'inst-env-mac') =>
      mem.rows.set(MAC_STORE_KEY, encM([B('bot-devex', 'Brennan devex')], inst))
    const targets = buildRelayedServerTargets(
      'host-linux',
      makeLinuxRpc({ relays: () => [] }).client,
      [
        relay('env-ok', 'Ok', { installationId: 'inst-1' }),
        relay('env-upd', 'Old', { relay: 'update-needed', installationId: 'inst-2' }),
        relay('env-stop', 'Stopped', { stoppedOnDesktop: true, installationId: 'inst-3' }),
        relay('env-rev', 'Revoked', { installationId: undefined })
      ],
      true
    )
    expect(targets.map((x) => [x.server, x.restorableOffline])).toEqual([
      ['env-ok', true],
      ['env-upd', false],
      ['env-stop', false],
      ['env-rev', false]
    ])

    const setRaw = (raw: string) => () =>
      void mem.rows.set(MAC_STORE_KEY, encodeDeviceStoreValue(raw, 0))
    const negCases: [string, MobileRelayHost, (() => void)?, boolean?][] = [
      ['update-needed', macRelay({ relay: 'update-needed' }), seedValid],
      ['stoppedOnDesktop', macRelay({ stoppedOnDesktop: true }), seedValid],
      ['revoked', macRelay({ installationId: undefined }), seedValid],
      ['re-paired', macRelay({ installationId: 'inst-new' }), () => seedValid('inst-old')],
      ['malformed', macRelay(), setRaw('{')],
      [
        'bad-v',
        macRelay(),
        setRaw(JSON.stringify({ v: 2, installationId: 'inst-env-mac', bots: [] }))
      ],
      ['failed-read', macRelay(), seedValid, true],
      ['no-previous-read', macRelay()]
    ]
    for (const [name, host, seed, fail] of negCases) {
      void (mem.rows.clear(), mem.setFailReads(fail === true), seed?.(), resetHost())
      expect(await offlineIds(host), name).toEqual([])
    }
    mem.setFailReads(false)
    for (const [host, kept] of [
      [macRelay({ installationId: 'inst-new' }), true],
      [macRelay({ installationId: undefined }), false]
    ] as const) {
      void (mem.rows.clear(), seedValid(), resetHost(), (mem.writeCalls.length = 0))
      expect([await offlineIds(host), mem.rows.has(MAC_STORE_KEY), mem.writeCalls.length]).toEqual([
        [],
        kept,
        kept ? 0 : 1
      ])
    }
    // Transient failed read/write on revoked/removed/re-paired cleanup retries on next snapshot without looping.
    for (const [kind, nextRelays, warm] of [
      ['revoked', [macRelay({ installationId: undefined })], false],
      ['removed', [], true],
      ['re-paired', [macRelay({ installationId: 'inst-new' })], true]
    ] as const) {
      void (mem.rows.clear(), resetHost())
      void (warm ? (keepMac([B('bot-devex', 'Brennan devex')]), await flushAct()) : seedValid())
      for (const [failR, failW, stillThere] of [
        [true, false, true],
        [false, true, true],
        [false, false, false]
      ] as const) {
        void (clr(), mem.setFailReads(failR), mem.setFailWrites(failW))
        void (reconcileMac(nextRelays), await flushAct())
        expect([mem.rows.has(MAC_STORE_KEY), ...rw()], kind).toEqual([stillThere, 1, failR ? 0 : 1])
      }
      void (clr(), reconcileMac(nextRelays), await flushAct())
      expect(rw(), `${kind}-done`).toEqual([0, 0])
    }
    // Re-pair cleanup seeing a different installation on disk clears storedInst without writing or retrying.
    const [newRow, newRelay] = [
      rec([B('new', 'New')], 'inst-new'),
      [macRelay({ installationId: 'inst-new' })]
    ]
    void (mem.rows.clear(), resetHost(), keepMac([B('bot-devex', 'Brennan devex')]))
    await flushAct()
    mem.rows.set(MAC_STORE_KEY, encM([B('new', 'New')], 'inst-new'))
    void (clr(), reconcileMac(newRelay), await flushAct())
    expect([...rw(), storedMac()]).toEqual([1, 0, newRow])
    void (clr(), reconcileMac(newRelay), await flushAct())
    expect(rw()).toEqual([0, 0])
    // Losing and regaining restorableOffline while staying offline re-restores cleanly.
    for (const patch of [{ stoppedOnDesktop: true }, { relay: 'update-needed' }] as const) {
      void (mem.rows.clear(), seedValid(), resetHost())
      let offRelays = [macRelay()]
      const rpcTog = makeLinuxRpc({ relays: () => offRelays })
      const mTog = await mountMentions({ client: rpcTog.client })
      expect(mTog.latest().bots.map((b) => b.id)).toEqual(['bot-devex'])
      void ((offRelays = [macRelay(patch)]), await reconnect(rpcTog.client))
      expect(mTog.latest().bots).toEqual([])
      void ((offRelays = [macRelay()]), await reconnect(rpcTog.client))
      expect(mTog.latest().bots.map((b) => b.id)).toEqual(['bot-devex'])
      await mTog.unmount()
    }
    const revoke = (v: boolean) => setKeptBotsRevoked('host-linux', v)
    for (const authFail of [false, true]) {
      void (seedValid(), resetHost())
      const rpc = makeLinuxRpc({ relays: () => [macRelay()] })
      const m = await mountMentions({ client: rpc.client })
      expect(m.latest().bots).toHaveLength(1)
      await m.update({ open: false })
      await act(async () => void (authFail && rpc.client.pushState('auth-failed'), revoke(true)))
      await flushAct()
      expect(m.latest().bots).toEqual([])
      await m.update({ open: true })
      expect(m.latest().bots).toEqual([])
      void (revoke(false), await m.unmount())
    }

    // Live answer wins over late cold restore; open fence + close/scope cancel drop restored rows.
    void (seedValid(), resetHost())
    let relays: MobileRelayHost[] = [macRelay()]
    const rpcRace = makeLinuxRpc({
      relays: () => relays,
      botsReply: () => botsOk([testBot('bot-live', 'Live Mac Bot')])
    })
    const releaseRead = mem.holdNextRead()
    const mRace = await mountMentions({ client: rpcRace.client })
    void ((relays = [macRelay({ relay: 'ready' })]), await reconnect(rpcRace.client))
    void (releaseRead(), await flushAct())
    expect(mRace.latest().bots.map((b) => [b.id, b.hostOffline])).toEqual([['bot-live', false]])
    await mRace.unmount()

    for (const action of ['fence', 'close', 'scope'] as const) {
      void (seedValid(), resetHost())
      const release = action === 'fence' ? null : mem.holdNextRead()
      const m = await mountOfflineMac()
      if (action === 'fence') {
        expect(m.latest().bots.map((b) => b.id)).toEqual(['bot-devex'])
        await act(async () => void revoke(true))
      } else {
        const other = {
          client: makeLinuxRpc({ relays: () => [] }).client,
          pairedHostId: 'host-other',
          hostKey: hostBotsKey('host-other')
        }
        void (await m.update(action === 'close' ? { open: false } : other), release?.())
      }
      await flushAct()
      expect(m.latest().bots, action).toEqual([])
      void (revoke(false), await m.unmount())
    }
  })

  it('prevents redundant reads, overlapping reads, unchanged encodes, fresh-page rewrites, and missing-id loops (Perf F1-F5, F7 & Probe I)', async () => {
    const makeHosts = (count: number, ready = false) =>
      Array.from({ length: count }, (_, i) =>
        relay(`env-${i}`, `Host ${i}`, {
          installationId: `inst-env-${i}`,
          ...(ready ? { relay: 'ready' as const } : {})
        })
      )

    // Perf F1-F3: closed=0 work, 5 empty reopens=0 extra reads, 10 overlapping=1 read, 10 & 100 hosts=1 mention-only read.
    const hosts10Off = makeHosts(10, false)
    const rpcEmpty = makeLinuxRpc({ relays: () => hosts10Off })
    const mEmpty = await mountMentions({ client: rpcEmpty.client, open: false })
    expect([...rw(), rpcEmpty.methods.length]).toEqual([0, 0, 0])
    void (await mEmpty.update({ open: true }), await mEmpty.update({ open: true }))
    expect([mem.readCalls.length, rpcEmpty.methods]).toEqual([1, ['mobileRelay.hosts.list']])
    clr()
    for (let i = 0; i < 5; i++) {
      void (await mEmpty.update({ open: false }), await mEmpty.update({ open: true }))
    }
    expect(mem.readCalls).toHaveLength(0)
    await mEmpty.unmount()

    const seedHosts = (count: number, sidebar = false) => {
      mem.rows.clear()
      for (let i = 0; i < count; i++) {
        const exec = `runtime:env-${i}` as const
        mem.rows.set(
          mentionListingStoreKey(exec),
          encM([B(`bot-${i}`, `Bot ${i}`)], `inst-env-${i}`)
        )
        void (sidebar && mem.rows.set(`bots.serverListing.v1|${exec}`, 'unused-sidebar-row'))
      }
    }
    void (seedHosts(10), resetHost(), clr())
    const releaseSlow = mem.holdNextRead()
    const rpcSlow = makeLinuxRpc({ relays: () => hosts10Off })
    const mSlow = await mountMentions({ client: rpcSlow.client })
    for (let i = 0; i < 10; i++) {
      await act(
        async () =>
          void (rpcSlow.client.pushState('disconnected'), rpcSlow.client.pushState('connected'))
      )
    }
    void (releaseSlow(), await flushAct())
    expect([mem.readCalls.length, mSlow.latest().bots.length]).toEqual([1, 10])
    await mSlow.unmount()

    for (const count of [10, 100]) {
      void (seedHosts(count, true), resetHost(), clr())
      const rpcCold = makeLinuxRpc({ relays: () => makeHosts(count, false) })
      const mCold = await mountMentions({ client: rpcCold.client })
      expect([
        mCold.latest().bots.length,
        ...rw(),
        mem.readCalls[0]?.length,
        mem.readCalls[0]!.every((k) => k.startsWith('bots.mentionListing.v1|')),
        rpcCold.methods
      ]).toEqual([count, 1, 0, count, true, ['mobileRelay.hosts.list']])
      await mCold.unmount()
    }

    // Perf F4 & F7/Probe I: 10 renames (with id) = 0 encodes/writes; 10 reconnects/renames (missing id) = 0 reads/writes.
    void (mem.rows.clear(), resetHost())
    let relays10 = makeHosts(10, true)
    const botsByExec = new Map(
      Array.from({ length: 10 }, (_, i) => [`runtime:env-${i}`, [testBot(`bot-${i}`, `Bot ${i}`)]])
    )
    const botsReply = (exec?: string) => botsOk(botsByExec.get(exec ?? '') ?? [])
    const rpcOnline = makeLinuxRpc({ relays: () => relays10, botsReply })
    const mOnline = await mountMentions({ client: rpcOnline.client })
    expect(mOnline.latest().bots).toHaveLength(10)
    void (clr(), (encCount.n = 0))
    const realNow = Date.now.bind(Date)
    let offsetMs = 0
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs)
    try {
      for (let i = 0; i < 10; i++) {
        offsetMs += 4_000
        relays10 = relays10.map((r, j) => (j === 0 ? { ...r, label: `Renamed ${i}` } : r))
        void (
          await act(async () => void (await relayHostsFeed(rpcOnline.client).readAll())),
          await flushAct()
        )
      }
      expect([encCount.n, mem.writeCalls.length]).toEqual([0, 0])
      await mOnline.unmount()

      // Perf F5: Fresh page with identical bots already saved = 0 store.write calls & 0 encodes.
      void (resetHost(), clr(), (encCount.n = 0))
      const mFresh = await mountMentions({
        client: makeLinuxRpc({ relays: () => relays10, botsReply }).client
      })
      expect([mFresh.latest().bots.length, mem.writeCalls.length, encCount.n]).toEqual([10, 0, 0])
      await mFresh.unmount()

      // Probe I / Perf F7: Ready relays omitting installationId do 0 reads & 0 writes across reconnects/renames.
      void (mem.rows.clear(), resetHost(), clr())
      let noIdRelays = makeHosts(10, true).map((r) => ({ ...r, installationId: undefined }))
      const rpcNoId = makeLinuxRpc({ relays: () => noIdRelays, botsReply })
      const mNoId = await mountMentions({ client: rpcNoId.client })
      expect([mNoId.latest().bots.length, ...rw()]).toEqual([10, 0, 0])
      for (let i = 0; i < 10; i++) {
        await reconnect(rpcNoId.client)
        offsetMs += 4_000
        noIdRelays = noIdRelays.map((r, j) => (j === 0 ? { ...r, label: `NoId ${i}` } : r))
        void (
          await act(async () => void (await relayHostsFeed(rpcNoId.client).readAll())),
          await flushAct()
        )
      }
      expect([...rw(), mem.rows.size]).toEqual([0, 0, 0])
      await mNoId.unmount()
    } finally {
      nowSpy.mockRestore()
    }
  })
})
