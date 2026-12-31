import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: vi.fn(async () => [])
}))
// Route keptServerBotStore through the real web-shell adapter so PageDeviceStore partitioning runs end-to-end.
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
import { seedConnectionHostStatus } from '../../query/host-status-query'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import {
  forgetHostBots,
  listedHostBotsMeta,
  publishHostBots,
  readListedHostBots
} from '../core/host-bot-store'
import { phoneBotSchema } from '../core/host-bots-operations'
import { botClientId, botListEpoch, hostBotsKey } from '../core/host-bots-read'
import { keepMentionBotListing, mentionListingStoreKey } from './kept-mention-bot-listings'
import { forgetKeptBots, setKeptBotsRevoked } from './kept-server-bot-listings'
import { keptServerBotStore as webKeptServerBotStore } from './kept-server-bot-store.web'
import { buildRelayedServerTargets, mobilePairedServerHostStore } from './paired-server-host-query'
import { useMobileCrossHostMentions } from './use-mobile-cross-host-mentions'

const t: Translate = (_k, fb) => fb
const MAC_EXEC = 'runtime:env-mac' as const
const MAC_KEY = hostBotsKey('host-linux', MAC_EXEC)
const MAC_STORE_KEY = mentionListingStoreKey(MAC_EXEC)
const LINUX_PROFILE = { id: 'host-linux', name: 'Linux', endpoint: '', lastConnected: 0 }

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

function decodeStoredJson(raw: string | undefined): unknown {
  const decoded = raw ? decodeDeviceStoreValue(raw) : undefined
  if (typeof decoded !== 'string') {
    throw new Error('expected encoded JSON string')
  }
  return JSON.parse(decoded)
}

function makeMemoryPageStore(opts?: { available?: () => boolean }) {
  const rows = new Map<string, string>()
  const readCalls: string[][] = []
  const writeCalls: PageDeviceStoreWriteOp[][] = []
  let readGate: (() => Promise<PageDeviceStoreRead | null>) | null = null
  let failReads = false
  const store: PageDeviceStore = {
    available: () => opts?.available?.() ?? true,
    async read(_table, keys) {
      readCalls.push([...keys])
      if (!store.available() || failReads) {
        return { status: 'unavailable' }
      }
      if (readGate) {
        const fn = readGate
        readGate = null
        const gated = await fn()
        if (gated) {
          return gated
        }
      }
      return { status: 'ok', values: keys.map((k) => rows.get(k) ?? null) }
    },
    async write(_table, ops) {
      writeCalls.push([...ops])
      if (!store.available()) {
        return { written: false, refusal: 'unavailable' }
      }
      if (ops.some((op) => !op.key)) {
        return { written: false, refusal: 'bad-key' }
      }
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
  const holdNextRead = () => {
    let release!: () => void
    readGate = () => new Promise((resolve) => void (release = () => resolve(null)))
    return () => release()
  }
  return {
    store,
    rows,
    readCalls,
    writeCalls,
    holdNextRead,
    setFailReads: (v: boolean) => void (failReads = v)
  }
}

function makeLinuxRpc(opts: {
  relays: () => MobileRelayHost[] | Promise<MobileRelayHost[]>
  botsReply?: () => { botsEnabled: boolean; bots: unknown[] }
  rosterReply?: () => { bots: { id: string; specialty: string }[] }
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
  const macStatus = {
    machineName: 'Brennan Mac',
    capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
    hostDescriptor: { installationId: 'inst-env-mac' }
  }
  const rawPush = client.pushState
  client.getState = () => state
  client.pushState = (next) => {
    if (next === 'connected' && state !== 'connected') {
      generation += 1
    }
    state = next
    if (next === 'connected') {
      seedConnectionHostStatus(client, linuxStatus)
    }
    rawPush(next)
  }
  client.sendRequest = async (method, _params, options?: SendRequestOptions) => {
    methods.push(method)
    if (method === 'mobileRelay.hosts.list') {
      return rpcSuccess(method, { hosts: await opts.relays() })
    }
    if (method === 'status.get') {
      return rpcSuccess(
        method,
        options?.envelope?.executionHost === MAC_EXEC ? macStatus : linuxStatus
      )
    }
    if (method === 'bots.list') {
      return rpcSuccess(method, opts.botsReply?.() ?? { botsEnabled: true, bots: [] })
    }
    if (method === 'bots.roster') {
      return rpcSuccess(method, opts.rosterReply?.() ?? { bots: [] })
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
  await act(async () => {
    client.pushState('disconnected')
    client.pushState('connected')
  })
  await flushAct()
}

async function mountMentions(initial: {
  client: RpcClient
  open?: boolean
  pairedHostId?: string
  hostKey?: string
}) {
  let latest!: ReturnType<typeof useMobileCrossHostMentions>
  let cur = {
    open: initial.open ?? true,
    client: initial.client,
    pairedHostId: initial.pairedHostId ?? 'host-linux',
    hostKey: initial.hostKey ?? hostBotsKey(initial.pairedHostId ?? 'host-linux')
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
    unmount: async () => {
      await act(async () => void root.unmount())
      await flushAct()
    }
  }
}

function destroyDocumentMemory(hostId = 'host-linux') {
  forgetHostBots(hostId)
  forgetKeptBots(hostId)
  mobilePairedServerHostStore.prune(new Set())
}

describe('durable per-server offline outbound mention listings (PR 2)', () => {
  let mem: ReturnType<typeof makeMemoryPageStore>

  beforeEach(() => {
    mem = makeMemoryPageStore()
    publishPageHostProfile(LINUX_PROFILE)
    publishPageDeviceStore(mem.store)
    destroyDocumentMemory('host-linux')
    destroyDocumentMemory('host-other')
  })

  afterEach(() => {
    destroyDocumentMemory('host-linux')
    destroyDocumentMemory('host-other')
    publishPageDeviceStore(null)
    publishPageHostProfile(null)
  })

  it('partitions kept-server-bot-store.web.ts per host across single-host and app pages, maps bad-key, and respects missing grant', async () => {
    publishPageDeviceStore(null)
    publishPageHostProfile(null)
    expect(await webKeptServerBotStore()).toBeNull()

    let granted = true
    const hostStore = makeMemoryPageStore({ available: () => granted })
    publishPageHostProfile(LINUX_PROFILE)
    publishPageDeviceStore(hostStore.store)

    const adapter = (await webKeptServerBotStore())!
    expect(await adapter.write('host-linux', 'cache', [{ key: 'k1', value: 'v1' }])).toEqual({
      written: true
    })
    expect(await adapter.read('host-linux', 'cache', ['k1'])).toEqual({
      status: 'ok',
      values: ['v1']
    })
    expect(await adapter.read('host-other', 'cache', ['k1'])).toEqual({ status: 'unavailable' })
    expect(await adapter.write('host-other', 'cache', [{ key: 'k1', value: 'v2' }])).toEqual({
      written: false,
      refusal: 'unavailable'
    })
    expect(hostStore.rows.get('k1')).toBe('v1')
    expect(await adapter.write('host-linux', 'cache', [{ key: '', value: 'v' }])).toEqual({
      written: false,
      refusal: 'unavailable'
    })
    granted = false
    expect(await adapter.read('host-linux', 'cache', ['k1'])).toEqual({ status: 'unavailable' })
    expect(await adapter.write('host-linux', 'cache', [{ key: 'k1', value: 'v3' }])).toEqual({
      written: false,
      refusal: 'unavailable'
    })

    const [linuxAppStore, macAppStore] = [makeMemoryPageStore(), makeMemoryPageStore()]
    const spy = vi.spyOn(pageComputers, 'readPageComputers').mockReturnValue({
      facts: () => NO_APP_FACTS,
      onFacts: () => () => {},
      hold: () => {},
      release: () => {},
      clientOf: () => null,
      storeOf: (id) => (id === 'host-linux' ? linuxAppStore.store : null),
      openStore: async (id) => (id === 'host-mac' ? macAppStore.store : null),
      onClients: () => () => {},
      act: async () => ({ done: false })
    })
    try {
      const appAdapter = (await webKeptServerBotStore())!
      expect(
        await appAdapter.write('host-linux', 'cache', [{ key: 'k', value: 'linux-v' }])
      ).toEqual({ written: true })
      expect(await appAdapter.write('host-other', 'cache', [{ key: 'k', value: 'nope' }])).toEqual({
        written: false,
        refusal: 'unavailable'
      })
      expect(linuxAppStore.rows.get('k')).toBe('linux-v')
      macAppStore.rows.set('k', 'mac-v')
      expect(await appAdapter.read('host-mac', 'cache', ['k'])).toEqual({
        status: 'ok',
        values: ['mac-v']
      })
      expect(await appAdapter.read('host-other', 'cache', ['k'])).toEqual({ status: 'unavailable' })
    } finally {
      spy.mockRestore()
    }
  })

  it('persists verified online outbound bots, survives document destroy/reopen offline dimmed & selectable, and keeps host-bot-store untouched', async () => {
    const devex = testBot('bot-devex', 'Brennan devex', { avatar: 'upload:devex.png' })
    const paused = testBot('bot-paused', 'Paused helper', { paused: true })
    const rpc1 = makeLinuxRpc({
      relays: () => [macRelay({ relay: 'ready' })],
      botsReply: () => ({ botsEnabled: true, bots: [devex, paused] }),
      rosterReply: () => ({ bots: [{ id: 'bot-devex', specialty: 'Desktop devex' }] })
    })

    const m1 = await mountMentions({ client: rpc1.client })
    expect(m1.latest().bots.map((b) => [b.id, b.paused, b.server, b.hostOffline])).toEqual([
      ['bot-devex', false, 'env-mac', false],
      ['bot-paused', true, 'env-mac', false]
    ])
    expect(mem.rows.has(`bots.serverListing.v1|${MAC_EXEC}`)).toBe(false)
    expect(decodeStoredJson(mem.rows.get(MAC_STORE_KEY))).toEqual({
      v: 1,
      installationId: 'inst-env-mac',
      bots: [
        { id: 'bot-devex', name: 'Brennan devex', paused: false },
        { id: 'bot-paused', name: 'Paused helper', paused: true }
      ]
    })

    await m1.update({ open: false })
    rpc1.client.pushState('disconnected')
    await m1.unmount()
    destroyDocumentMemory('host-linux')

    mem.readCalls.length = 0
    mem.writeCalls.length = 0
    const rpc2 = makeLinuxRpc({ relays: () => [macRelay()] })
    const m2 = await mountMentions({ client: rpc2.client })

    expect([mem.readCalls.length, mem.writeCalls.length]).toEqual([1, 0])
    expect(rpc2.methods).toEqual(['mobileRelay.hosts.list'])
    expect(m2.latest().bots).toEqual([
      {
        key: `${MAC_KEY}\0bot-devex`,
        id: 'bot-devex',
        name: 'Brennan devex',
        paused: false,
        avatar: { kind: 'text', text: 'B' },
        own: false,
        server: 'env-mac',
        hostLabel: 'Brennan Mac',
        hostOffline: true
      },
      {
        key: `${MAC_KEY}\0bot-paused`,
        id: 'bot-paused',
        name: 'Paused helper',
        paused: true,
        avatar: { kind: 'text', text: 'P' },
        own: false,
        server: 'env-mac',
        hostLabel: 'Brennan Mac',
        hostOffline: true
      }
    ])
    expect(
      createScopedBotLookup(new Map(), m2.latest().slices)('bot-devex', 'env-mac')?.hostOffline
    ).toBe(true)
    expect(readListedHostBots(MAC_KEY)).toEqual([])
    expect(listedHostBotsMeta(MAC_KEY)).toBeUndefined()

    await m2.update({ open: false })
    await m2.update({ open: true })
    expect([mem.readCalls.length, mem.writeCalls.length]).toEqual([1, 0])
    await m2.unmount()
  })

  it('falls back read-only to bots.serverListing.v1 when @ was never opened online', async () => {
    const serverKey = `bots.serverListing.v1|${MAC_EXEC}`
    const base = {
      kind: 'listed',
      hostId: MAC_EXEC,
      hostLabel: 'Brennan Mac',
      installationId: 'inst-env-mac',
      bots: [testBot('bot-sidebar', 'Sidebar Devex', { avatar: 'upload:pic.png' })],
      hideBotCreated: false,
      view: {},
      workspaceLineage: {},
      worktreeLineage: {}
    }
    const encoded = encodeDeviceStoreValue(JSON.stringify(base), 0)
    mem.rows.set(serverKey, encoded)

    const m = await mountMentions({ client: makeLinuxRpc({ relays: () => [macRelay()] }).client })
    expect(m.latest().bots).toMatchObject([
      {
        id: 'bot-sidebar',
        name: 'Sidebar Devex',
        paused: false,
        avatar: { kind: 'text', text: 'S' },
        server: 'env-mac',
        hostOffline: true
      }
    ])
    expect(mem.writeCalls).toHaveLength(0)
    expect(mem.rows.get(serverKey)).toBe(encoded)
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(false)
    await m.unmount()

    for (const bad of [
      { ...base, createRefusal: 'bots-off' },
      { ...base, installationId: 'inst-other' },
      { ...base, hostId: 'runtime:env-other' }
    ]) {
      mem.rows.set(serverKey, encodeDeviceStoreValue(JSON.stringify(bad), 0))
      destroyDocumentMemory('host-linux')
      const mBad = await mountMentions({
        client: makeLinuxRpc({ relays: () => [macRelay()] }).client
      })
      expect(mBad.latest().bots).toEqual([])
      await mBad.unmount()
    }
  })

  it('persists warm complete hits, skips incomplete responses, and deletes on empty/disabled/removed/revoked/re-paired/oversized', async () => {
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
    expect(warmRpc.methods).not.toContain('bots.list')
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(true)
    await mWarm.unmount()
    destroyDocumentMemory('host-linux')

    let relays: MobileRelayHost[] = [macRelay({ relay: 'ready' })]
    let botsReply: { botsEnabled: boolean; bots: unknown[] } = {
      botsEnabled: true,
      bots: [renamed, { invalid: true }]
    }
    const rpc = makeLinuxRpc({ relays: () => relays, botsReply: () => botsReply })
    const mLive = await mountMentions({ client: rpc.client })
    expect(listedHostBotsMeta(MAC_KEY)?.incomplete).toBe(true)
    expect(decodeStoredJson(mem.rows.get(MAC_STORE_KEY))).toEqual({
      v: 1,
      installationId: 'inst-env-mac',
      bots: [{ id: 'bot-devex', name: 'Brennan devex', paused: false }]
    })

    botsReply = { botsEnabled: true, bots: [renamed] }
    await reconnect(rpc.client)
    expect(decodeStoredJson(mem.rows.get(MAC_STORE_KEY))).toEqual({
      v: 1,
      installationId: 'inst-env-mac',
      bots: [{ id: 'bot-devex', name: 'Renamed devex', paused: false }]
    })

    botsReply = { botsEnabled: false, bots: [renamed] }
    await reconnect(rpc.client)
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(false)
    await mLive.unmount()
    destroyDocumentMemory('host-linux')

    const mAfterDisable = await mountMentions({
      client: makeLinuxRpc({ relays: () => [macRelay()] }).client
    })
    expect(mAfterDisable.latest().bots).toEqual([])
    await mAfterDisable.unmount()
    destroyDocumentMemory('host-linux')

    keepMentionBotListing('host-linux', MAC_EXEC, 'inst-env-mac', [devex])
    await flushAct()
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(true)
    const mEmpty = await mountMentions({
      client: makeLinuxRpc({
        relays: () => [macRelay({ relay: 'ready' })],
        botsReply: () => ({ botsEnabled: true, bots: [] })
      }).client
    })
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(false)
    await mEmpty.unmount()
    destroyDocumentMemory('host-linux')

    for (const nextRelays of [
      [],
      [macRelay({ installationId: undefined })],
      [macRelay({ installationId: 'inst-repaired' })]
    ]) {
      relays = [macRelay({ relay: 'ready' })]
      const rpcTr = makeLinuxRpc({
        relays: () => relays,
        botsReply: () => ({ botsEnabled: true, bots: [devex] })
      })
      const mTr = await mountMentions({ client: rpcTr.client })
      expect(mem.rows.has(MAC_STORE_KEY)).toBe(true)
      relays = nextRelays
      await reconnect(rpcTr.client)
      expect(mem.rows.has(MAC_STORE_KEY)).toBe(false)
      expect(mTr.latest().bots).toEqual([])
      await mTr.unmount()
      destroyDocumentMemory('host-linux')
    }

    keepMentionBotListing('host-linux', MAC_EXEC, 'inst-env-mac', [devex])
    await flushAct()
    keepMentionBotListing(
      'host-linux',
      MAC_EXEC,
      'inst-env-mac',
      Array.from({ length: 4000 }, (_, i) => ({
        id: `bot-${i}`,
        name: `N${i}-${'x'.repeat(120)}`,
        paused: false
      }))
    )
    await flushAct()
    expect(mem.rows.has(MAC_STORE_KEY)).toBe(false)
  })

  it('enforces restore gates, cancels stale restores, and lets live win over late restore', async () => {
    const liveBot = testBot('bot-live', 'Live Mac Bot')
    const seedValid = (inst = 'inst-env-mac') =>
      mem.rows.set(
        MAC_STORE_KEY,
        encodeDeviceStoreValue(
          JSON.stringify({
            v: 1,
            installationId: inst,
            bots: [{ id: 'bot-devex', name: 'Brennan devex', paused: false }]
          }),
          0
        )
      )

    const probeRpc = makeLinuxRpc({ relays: () => [] })
    expect(
      buildRelayedServerTargets(
        'host-linux',
        probeRpc.client,
        [
          relay('env-ok', 'Ok', { installationId: 'inst-1' }),
          relay('env-upd', 'Old', { relay: 'update-needed', installationId: 'inst-2' }),
          relay('env-stop', 'Stopped', { stoppedOnDesktop: true, installationId: 'inst-3' }),
          relay('env-rev', 'Revoked', { installationId: undefined })
        ],
        true
      ).map((target) => [target.server, target.restorableOffline])
    ).toEqual([
      ['env-ok', true],
      ['env-upd', false],
      ['env-stop', false],
      ['env-rev', false]
    ])

    const negCases: { name: string; host: MobileRelayHost; seed?: () => void; fail?: boolean }[] = [
      { name: 'update-needed', host: macRelay({ relay: 'update-needed' }), seed: seedValid },
      { name: 'stoppedOnDesktop', host: macRelay({ stoppedOnDesktop: true }), seed: seedValid },
      { name: 'revoked', host: macRelay({ installationId: undefined }), seed: seedValid },
      {
        name: 're-paired',
        host: macRelay({ installationId: 'inst-new' }),
        seed: () => seedValid('inst-old')
      },
      {
        name: 'malformed-json',
        host: macRelay(),
        seed: () => mem.rows.set(MAC_STORE_KEY, encodeDeviceStoreValue('{not-json', 0))
      },
      {
        name: 'bad-version',
        host: macRelay(),
        seed: () =>
          mem.rows.set(
            MAC_STORE_KEY,
            encodeDeviceStoreValue(
              JSON.stringify({
                v: 2,
                installationId: 'inst-env-mac',
                bots: [{ id: 'b', name: 'B', paused: false }]
              }),
              0
            )
          )
      },
      { name: 'failed-read', host: macRelay(), seed: seedValid, fail: true },
      { name: 'no-previous-read', host: macRelay() }
    ]
    for (const c of negCases) {
      mem.rows.clear()
      mem.setFailReads(c.fail === true)
      c.seed?.()
      destroyDocumentMemory('host-linux')
      const m = await mountMentions({ client: makeLinuxRpc({ relays: () => [c.host] }).client })
      expect(m.latest().bots, c.name).toEqual([])
      await m.unmount()
    }
    mem.setFailReads(false)

    seedValid()
    destroyDocumentMemory('host-linux')
    const rpcAuth = makeLinuxRpc({ relays: () => [macRelay()] })
    const mAuth = await mountMentions({ client: rpcAuth.client })
    expect(mAuth.latest().bots.map((b) => b.id)).toEqual(['bot-devex'])
    await act(async () => void rpcAuth.client.pushState('auth-failed'))
    await flushAct()
    expect(mAuth.latest().bots).toEqual([])
    await mAuth.unmount()

    seedValid()
    destroyDocumentMemory('host-linux')
    let relays: MobileRelayHost[] = [macRelay()]
    const rpcRace = makeLinuxRpc({
      relays: () => relays,
      botsReply: () => ({ botsEnabled: true, bots: [liveBot] })
    })
    const releaseRead = mem.holdNextRead()
    const mRace = await mountMentions({ client: rpcRace.client })
    relays = [macRelay({ relay: 'ready' })]
    await reconnect(rpcRace.client)
    expect(mRace.latest().bots.map((b) => [b.id, b.hostOffline])).toEqual([['bot-live', false]])
    releaseRead()
    await flushAct()
    expect(mRace.latest().bots.map((b) => [b.id, b.hostOffline])).toEqual([['bot-live', false]])
    await mRace.unmount()

    seedValid()
    destroyDocumentMemory('host-linux')
    const mFence = await mountMentions({
      client: makeLinuxRpc({ relays: () => [macRelay()] }).client
    })
    expect(mFence.latest().bots.map((b) => b.id)).toEqual(['bot-devex'])
    await act(async () => void setKeptBotsRevoked('host-linux', true))
    await flushAct()
    expect(mFence.latest().bots).toEqual([])
    setKeptBotsRevoked('host-linux', false)
    await mFence.unmount()

    for (const cancel of ['close', 'scope'] as const) {
      seedValid()
      destroyDocumentMemory('host-linux')
      const release = mem.holdNextRead()
      const m = await mountMentions({
        client: makeLinuxRpc({ relays: () => [macRelay()] }).client
      })
      if (cancel === 'close') {
        await m.update({ open: false })
      } else {
        await m.update({
          client: makeLinuxRpc({ relays: () => [] }).client,
          pairedHostId: 'host-other',
          hostKey: hostBotsKey('host-other')
        })
      }
      release()
      await flushAct()
      expect(m.latest().bots, cancel).toEqual([])
      await m.unmount()
    }
  })

  it('does zero work when closed or per keystroke, batches cold reads, and scales cleanly from 10 to 100 hosts', async () => {
    const seedHosts = (count: number) => {
      mem.rows.clear()
      return Array.from({ length: count }, (_, i) => {
        const env = `env-${i}`
        const inst = `inst-${i}`
        mem.rows.set(
          mentionListingStoreKey(`runtime:${env}`),
          encodeDeviceStoreValue(
            JSON.stringify({
              v: 1,
              installationId: inst,
              bots: [{ id: `bot-${i}`, name: `Bot ${i}`, paused: false }]
            }),
            0
          )
        )
        return relay(env, `Host ${i}`, { installationId: inst })
      })
    }

    const hosts10 = seedHosts(10)
    const rpcClosed = makeLinuxRpc({ relays: () => hosts10 })
    const mClosed = await mountMentions({ client: rpcClosed.client, open: false })
    expect([mem.readCalls.length, mem.writeCalls.length, rpcClosed.methods.length]).toEqual([
      0, 0, 0
    ])

    await mClosed.update({ open: true })
    expect(mClosed.latest().bots).toHaveLength(10)
    expect([mem.readCalls.length, mem.writeCalls.length]).toEqual([1, 0])
    expect(rpcClosed.methods).toEqual(['mobileRelay.hosts.list'])

    await mClosed.update({ open: true })
    await mClosed.update({ open: true })
    expect([mem.readCalls.length, mem.writeCalls.length]).toEqual([1, 0])
    expect(rpcClosed.methods).toEqual(['mobileRelay.hosts.list'])
    await mClosed.unmount()

    destroyDocumentMemory('host-linux')
    mem.readCalls.length = 0
    mem.writeCalls.length = 0
    const hosts100 = seedHosts(100)
    const rpc100 = makeLinuxRpc({ relays: () => hosts100 })
    const m100 = await mountMentions({ client: rpc100.client })
    expect(m100.latest().bots).toHaveLength(100)
    expect(mem.readCalls).toHaveLength(1)
    expect(mem.readCalls[0]).toHaveLength(200)
    expect(mem.writeCalls).toHaveLength(0)
    expect(rpc100.methods).toEqual(['mobileRelay.hosts.list'])
    await m100.unmount()
  })
})
