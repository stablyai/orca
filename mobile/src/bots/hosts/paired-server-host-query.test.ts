import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { makeTestBot } from '../../../../src/shared/bots/bot.test-fixture'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import {
  dropSharedHostListLoad,
  subscribeHostListLoadRevision
} from '../../host-catalog/host-list-load-sharing'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import * as hbs from '../core/host-bot-store'
const { publishHostBots, readListedHostBotsForSource, subscribeHostBots: sb } = hbs
import { phoneBotSchema } from '../core/host-bots-operations'
import { botClientId, botListSource, hostBotsKey } from '../core/host-bots-read'
import * as cp from './mobile-cross-host-purposes'
import {
  buildPairingTargets,
  buildRelayedServerTargets,
  fingerprintPublicKeyB64,
  isPairedSnapshotValid,
  loadPublicHostCatalog,
  mobilePairedServerHostStore,
  pairedHostEpoch,
  requestPairedServerHost,
  resolveMobileCrossHostSources,
  type PairedServerHostSnapshot,
  type PublicHostCatalogEntry
} from './paired-server-host-query'

const catalogRows = vi.hoisted((): HostCatalogEntry[] => [])
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: vi.fn(async () => catalogRows)
}))

const PUB_KEY_B64 = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
const PUB_KEY_FINGERPRINT = 'S7Bvjk46dxXSAdVz0KpCN2LlXavWGiwCJ4-lbMbSlOA'
const RELAY_CAPS = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]

const srv = (environmentId: string, serverName: string, serverKey: string) => ({
  environmentId,
  serverName,
  serverKey,
  access: 'allowed' as const,
  supported: true as const
})

const relayRow = (
  hostId: `runtime:${string}`,
  label: string,
  installationId: string,
  ready = true
) => ({
  hostId,
  label,
  health: ready ? ('available' as const) : ('disconnected' as const),
  relay: ready ? ('ready' as const) : ('unavailable' as const),
  installationId
})

const statusOk = (machineName: string, installationId: string) => ({
  id: 's',
  ok: true as const,
  result: { machineName, hostDescriptor: { installationId } }
})

const okR = (result: unknown) => ({ id: 'r', ok: true as const, result })
const er = (code: string, m = 'n') => ({ id: 'e', ok: false as const, error: { code, message: m } })

describe('paired-server-host-query and Part 2a mobile plumbing', () => {
  beforeEach(() => {
    catalogRows.length = 0
    mobilePairedServerHostStore.prune(new Set())
  })

  it('projects only public host catalog fields without leaking deviceToken or profile', async () => {
    const profile: HostProfile = {
      id: 'host-mac',
      name: 'Mac',
      personalName: 'Work Mac',
      lastKnownMachineName: 'brennan-mac',
      endpoint: 'https://10.0.0.2:7777',
      deviceToken: 'secret-device-token',
      publicKeyB64: PUB_KEY_B64,
      lastConnected: 1_700_000_000_000
    }
    catalogRows.push({
      ...profile,
      credentialStatus: 'ready',
      profile
    })

    const entry = (await loadPublicHostCatalog()).get('host-mac')
    expect(entry).toEqual({
      id: 'host-mac',
      name: 'Mac',
      personalName: 'Work Mac',
      lastKnownMachineName: 'brennan-mac',
      publicKeyB64: PUB_KEY_B64
    })
    expect(Object.keys(entry ?? {}).sort()).toEqual([
      'id',
      'lastKnownMachineName',
      'name',
      'personalName',
      'publicKeyB64'
    ])
    expect(Object.hasOwn(entry ?? {}, 'deviceToken')).toBe(false)
    expect(Object.hasOwn(entry ?? {}, 'profile')).toBe(false)
    expect(Object.hasOwn(entry ?? {}, 'endpoint')).toBe(false)
  })

  it('notifies host list revision subscribers on drop and stops after unsubscribe', () => {
    let calls = 0
    const unsub = subscribeHostListLoadRevision(() => {
      calls += 1
    })
    dropSharedHostListLoad()
    expect(calls).toBe(1)
    unsub()
    dropSharedHostListLoad()
    expect(calls).toBe(1)
  })

  it('rejects host bot snapshots whose published source does not match the caller source', () => {
    const bot = phoneBotSchema.parse(makeTestBot({ id: 'bot-1', name: 'Devex' }))
    const sourcedKey = 'host-source-check\nlocal'
    publishHostBots(sourcedKey, { bots: [bot], hideBotCreated: false }, 42)
    expect(readListedHostBotsForSource(sourcedKey, 42)).toEqual([bot])
    expect(readListedHostBotsForSource(sourcedKey, 99)).toBeUndefined()
    expect(readListedHostBotsForSource(sourcedKey)).toEqual([bot])

    const unsourcedKey = 'host-unsourced-check\nlocal'
    publishHostBots(unsourcedKey, { bots: [bot], hideBotCreated: false })
    expect(readListedHostBotsForSource(unsourcedKey, 42)).toEqual([bot])
    expect(readListedHostBotsForSource('missing-host\nlocal', 42)).toBeUndefined()
  })

  it('fingerprints base64 public keys as sha256 base64url and rejects empty or malformed keys', () => {
    expect(fingerprintPublicKeyB64(PUB_KEY_B64)).toBe(PUB_KEY_FINGERPRINT)
    expect(fingerprintPublicKeyB64('')).toBeNull()
    expect(fingerprintPublicKeyB64('%%%not-base64%%%')).toBeNull()
  })

  it('serializes status->servers, cancels, swaps client, validates, handles errors', async () => {
    type Res = Parameters<ReturnType<typeof createFakeRpcClient>['requests'][number]['resolve']>[0]
    type Opt = { x?: typeof c; w?: () => boolean; on?: () => void; same?: boolean }
    let [gen, want] = [0, true]
    const c = createFakeRpcClient({ getGeneration: () => gen, getLastConnectedAt: () => 100 })
    const [key, sK, sL] = [hostBotsKey('host-mac'), srv('env-k', 'K', 'k'), srv('env-l', 'L', 'l')]
    const ent = (k = key) => mobilePairedServerHostStore.getEntry(k)
    const tick = () => new Promise<void>((r) => queueMicrotask(() => queueMicrotask(r)))
    const reqH = (k: string, x: typeof c, o: { fresh?: boolean; wanted?: () => boolean }) =>
      requestPairedServerHost({ hostKey: k, rpcClient: x, exec: 'local' }, o)
    const run = async (id: string, res?: Res | Error, opt?: Opt) => {
      const [x, o] = [((gen += opt?.same ? 0 : 1), opt?.x ?? c), { fresh: true, wanted: opt?.w }]
      const p = ((x.requests.length = 0), reqH(key, x, o))
      const s = x.requests.find((r) => r.method === 'status.get')
      const eq = () => expect(x.requests.map((r) => r.method)).toEqual(['status.get'])
      void (s && (eq(), opt?.on?.(), s.resolve(statusOk('Host A', id))))
      const q = (await tick(), x.requests.find((r) => r.method === 'pairedServerAsks.servers'))
      void (q && res !== undefined && (res instanceof Error ? q.reject(res) : q.resolve(res)))
      return (await p, ent())
    }
    const ok = (x = c, installationId?: string, k = key) =>
      isPairedSnapshotValid({ rpcClient: x, exec: 'local', installationId }, ent(k))
    const reqs = () => c.requests.map((r) => r.method).join(',')
    const sv = (e?: ReturnType<typeof ent>) => e?.read.servers.length ?? -1
    const eA = await run('inst-a', okR({ servers: [sK] }))
    const m = eA?.meta
    const aF = `${m?.machineName === 'Host A' && m.sourceId === botClientId(c)},${m?.epoch === pairedHostEpoch(c, 'local')},${eA?.complete},${ok(c, 'inst-a')},${ok(c, 'inst-x')}`
    expect(eA?.read).toEqual({ installationId: 'inst-a', servers: [sK] })
    await run('inst-a', undefined, { w: () => want, on: () => (want = false) })
    const [r2, r3] = [`${reqs()}:${ok()}`, (await run('   '), reqs())]
    const eU = await run('inst-old', er('method_not_found'))
    const eF = await run('inst-a', er('forbidden', 'Method not available to mobile clients'))
    const tErr = (await run('inst-a', okR({ servers: [sK, sL] })), new Error('t'))
    const [e1, e2] = [await run('inst-a', tErr, { same: true }), await run('inst-a', tErr)]
    const oC = createFakeRpcClient({ getGeneration: () => 1, getLastConnectedAt: () => 200 })
    const [e3, kept] = [await run('inst-a', tErr, { x: oC, same: true }), ent()]
    await run('inst-a', undefined, { on: () => (gen += 1) })
    const [cA, cB, rk] = [createFakeRpcClient(), createFakeRpcClient(), hostBotsKey('h-swap')]
    const [pA1, pA2, pB] = [cA, cA, cB].map((x) => reqH(rk, x, { wanted: () => true }))
    void (cA.requests[0]!.resolve(statusOk('A', 'iA')), await Promise.all([pA1, pA2]))
    void (cB.requests[0]!.resolve(statusOk('B', 'iB')), await tick())
    void (cB.requests[1]!.resolve(okR({ servers: [] })), await pB)
    const o = `${aF}|${r2}|${r3}|${eU?.complete},${eF?.read.installationId},${sv(eF)}|${sv(e1)},${sv(e2)},${sv(e3)},${ok()}|${reqs()}:${ent() === kept}|${cA.requests.length}:${ok(cB, undefined, rk)}`
    const e1s = 'true,true,true,true,false|status.get:false|status.get|true,inst-a,0'
    expect(o).toBe(`${e1s}|2,0,0,false|status.get:true|1:true`)
  })

  it('guards relay targets and reads on relaysToServers capability and RPC envelope support', async () => {
    const relayRows = [relayRow('runtime:env-lin', 'Linux Box', 'inst-lin')]
    const noEnvelopeBridge = Object.assign(createFakeRpcClient({ getState: () => 'connected' }), {
      carriesRpcEnvelope: () => false
    })
    expect(
      buildRelayedServerTargets('host-mac', noEnvelopeBridge, relayRows, true, RELAY_CAPS)
    ).toEqual([])

    const capableClient = createFakeRpcClient({ getState: () => 'connected' })
    expect(buildRelayedServerTargets('host-mac', capableClient, relayRows, true, [])).toEqual([])
    expect(
      buildRelayedServerTargets('host-mac', capableClient, relayRows, true, RELAY_CAPS)
    ).toHaveLength(1)

    const [rk, b] = [hostBotsKey('host-mac', 'runtime:env-lin'), noEnvelopeBridge]
    await requestPairedServerHost({ hostKey: rk, rpcClient: b, exec: 'runtime:env-lin' })
    expect(noEnvelopeBridge.requests).toHaveLength(0)
  })

  it('plans cross-host sources using live connected flags and server key matching', () => {
    const macClient = createFakeRpcClient({ getState: () => 'connected' })
    const wslClient = createFakeRpcClient({ getState: () => 'reconnecting' })
    const relayRows = [
      relayRow('runtime:env-lin', 'Linux Box', 'inst-lin', true),
      relayRow('runtime:env-off', 'Sleepy Box', 'inst-off', false)
    ]

    expect(
      buildRelayedServerTargets('host-mac', macClient, relayRows, false, RELAY_CAPS).map((t) => [
        t.server,
        t.offline
      ])
    ).toEqual([
      ['env-lin', true],
      ['env-off', true]
    ])
    const onlineServerTargets = buildRelayedServerTargets(
      'host-mac',
      macClient,
      relayRows,
      true,
      RELAY_CAPS
    )
    expect(onlineServerTargets.map((t) => [t.server, t.offline])).toEqual([
      ['env-lin', false],
      ['env-off', true]
    ])

    const catalogById = new Map<string, PublicHostCatalogEntry>([
      [
        'host-mac',
        { id: 'host-mac', name: 'Mac', personalName: 'My Mac', publicKeyB64: PUB_KEY_B64 }
      ],
      ['host-wsl', { id: 'host-wsl', name: 'WSL', publicKeyB64: '' }]
    ])
    const pairingTargets = buildPairingTargets(
      'host-mac',
      macClient,
      onlineServerTargets,
      [{ hostId: 'host-wsl', client: wslClient, connected: true }],
      catalogById,
      true
    )
    const snapshots = new Map<string, PairedServerHostSnapshot>([
      [
        hostBotsKey('host-mac'),
        {
          read: { installationId: 'inst-mac', servers: [srv('env-lin', 'Linux', 'key-lin')] },
          machineName: 'Mac Studio',
          complete: true
        }
      ],
      [
        hostBotsKey('host-wsl'),
        {
          read: {
            installationId: 'inst-wsl',
            servers: [
              srv('env-wsl-mac', 'Mac', PUB_KEY_FINGERPRINT),
              srv('env-wsl-lin', 'Linux', 'key-lin')
            ]
          },
          machineName: 'WSL Machine',
          complete: true
        }
      ]
    ])

    // Direct chat on host-mac: includes relayed server + paired client matched via publicKey fingerprint.
    expect(
      resolveMobileCrossHostSources({
        hostKey: hostBotsKey('host-mac'),
        pairedHostId: 'host-mac',
        activeEnvId: null,
        activeInstallId: 'inst-mac',
        serverTargets: onlineServerTargets,
        pairingTargets,
        snapshots,
        catalogById
      }).map((s) => [s.hostKey, s.server, s.client, s.hostLabel, s.offline])
    ).toEqual([
      [hostBotsKey('host-mac', 'runtime:env-lin'), 'env-lin', undefined, 'Linux Box', false],
      [hostBotsKey('host-mac', 'runtime:env-off'), 'env-off', undefined, 'Sleepy Box', true],
      [hostBotsKey('host-wsl'), undefined, 'inst-wsl', 'WSL Machine', false]
    ])

    // Relayed server chat on env-lin: omits serverTargets (no double-hop) and includes paired clients.
    expect(
      resolveMobileCrossHostSources({
        hostKey: hostBotsKey('host-mac', 'runtime:env-lin'),
        pairedHostId: 'host-mac',
        activeEnvId: 'env-lin',
        activeInstallId: 'inst-lin',
        serverTargets: onlineServerTargets,
        pairingTargets,
        snapshots,
        catalogById
      }).map((s) => [s.hostKey, s.server, s.client, s.hostLabel])
    ).toEqual([
      [hostBotsKey('host-mac'), undefined, 'inst-mac', 'My Mac'],
      [hostBotsKey('host-wsl'), undefined, 'inst-wsl', 'WSL Machine']
    ])
  })

  it('evicts relay mismatch, handles roster error/TTL, flushes empty, prunes churn', async () => {
    const [t, yes, noop] = [(_k: string, f?: string) => f ?? '', () => true, () => {}]
    const bot = (id: string, name = id) => phoneBotSchema.parse(makeTestBot({ id, name }))
    let [list1, gen, down, rErr] = [[bot('b1', 'One')], 1, false, false]
    const caps = [...RELAY_CAPS, BOTS_MOBILE_RUNTIME_CAPABILITY]
    const rA = { ...relayRow('runtime:env-a', 'EA', '', true), installationId: undefined }
    const hosts = [relayRow('runtime:env-1', 'E1', 'i1', true), rA]
    const mk = (id: string, fn: () => ReturnType<typeof bot>[]) => {
      const c = createFakeRpcClient({ getState: () => 'connected', getGeneration: () => gen })
      const base = c.sendRequest.bind(c)
      c.sendRequest = (m, p, o) => {
        const [pr, ex, req] = [base(m, p, o), o?.envelope?.executionHost, c.requests.at(-1)!]
        const bots = ex === 'runtime:env-1' ? list1 : ex === 'runtime:env-a' ? [bot('a1')] : fn()
        const sid = ex === 'runtime:env-a' ? 'inst-a' : ex === 'runtime:env-1' ? 'i1' : id
        const map: Record<string, unknown> = {
          'mobileRelay.hosts.list': { hosts },
          'status.get': { capabilities: caps, ...statusOk('H', sid).result },
          'bots.list': { bots, botsEnabled: true, hideBotCreatedWorkspaces: false },
          'bots.roster': { bots: [{ id: bots[0]?.id ?? 'b1', specialty: 'Ops' }] },
          'pairedServerAsks.servers': { servers: [srv('e', 'M', PUB_KEY_FINGERPRINT)] }
        }
        const res = m === 'bots.roster' && rErr ? er('internal') : okR(map[m] ?? {})
        const bad = m === 'mobileRelay.hosts.list' && down
        return (void (bad ? req.reject(new Error('d')) : req.resolve(res)), pr)
      }
      return c
    }
    const [mBot, ak, ps] = [[bot('m1')], hostBotsKey('h-mac'), mobilePairedServerHostStore]
    const mac = mk('inst-mac', () => mBot)
    const [staged, rid] = [new Map<string, cp.StagedHost>(), Symbol()]
    const feed = (cp.crossHostReader(rid), relayHostsFeed(mac))
    type P = { hostId: string; client: typeof mac; connected: boolean }
    const topo = (c: typeof mac, f: typeof feed, p: P[]) => {
      const a = [c, c, ak, 'h-mac', null, 'inst-mac'] as const
      return cp.resolveCrossHostTopology(a, [f, RELAY_CAPS, p, rid], yes, noop)
    }
    const src = (await topo(mac, feed, []))!
    const [t1, tA] = ['env-1', 'env-a'].map((s) => src.find((x) => x.server === s)!)
    const sc = (x: typeof t1) => cp.syncCachedHost(staged, x!, feed, t)
    const go = (x: typeof t1) => (sc(x), cp.fetchAndStageHost(staged, x!, feed, () => t, yes))
    const [f1, fA] = [await go(t1), ((rErr = true), await go(tA))]
    const rOk = `${fA}:${staged.get(tA!.hostKey)?.mentionBots[0]?.purpose ?? '-'}`
    const wF = ((rErr = false), sc(t1).fetch)
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    list1 = [bot('b1', 'One'), bot('b2', 'Two')]
    const ttl = `${wF},${sc(t1).fetch},${await go(t1)},${staged.get(t1!.hostKey)?.mentionBots.length}`
    spy.mockRestore()
    const nullW = !readListedHostBotsForSource(tA!.hostKey, botListSource(tA!.rpcClient), null)
    const ev = sc({ ...tA!, installationId: 'inst-b', offline: true })
    const emp = ((list1 = []), (gen = 2), (down = true), await go(t1))
    const c0 = { id: 'h-mac', name: 'M', endpoint: '', publicKeyB64: PUB_KEY_B64 }
    catalogRows.push({ ...c0, lastConnected: 1, credentialStatus: 'ready', profile: null })
    const bM = mk('inst-mac', () => mBot)
    const [bF, has] = [relayHostsFeed(bM), (k: string) => !!readListedHostBotsForSource(k)]
    publishHostBots(ak, { bots: mBot, hideBotCreated: false })
    const mkP = (h: string) => ({ hostId: h, client: mk(h, () => [bot(h)]), connected: true })
    const [p1, p2, k1, k2] = [mkP('p1'), mkP('p2'), hostBotsKey('p1'), hostBotsKey('p2')]
    const off1 = (await go((await topo(bM, bF, [p1]))![0]!), sb(noop, k1))
    await go((await topo(bM, bF, [p2]))![0]!)
    const [wk, off2, def2] = [has(k1), sb(noop, k2), hbs.evictUnwatchedHostBots(k2)]
    void (off1(), expect(has(k1)).toBe(false), await topo(bM, bF, [p2]), off2())
    const churn = `${!!ps.getEntry(k1)},${wk},${def2},${has(k2)}`
    cp.crossHostReader(rid, null)
    const unm = `${ps.getSnapshot().size},${cp.remotePurposesCacheSizeForTests()},${has(k2)},${has(ak)},${hbs.evictUnwatchedHostBots(ak)}`
    const got = `${f1},${rOk}|${ttl}|${nullW}|${ev.changed},${staged.has(tA!.hostKey)}|${emp},${staged.get(t1!.hostKey)?.mentionBots.length}|${churn}|${unm}`
    const ex = 'staged,staged:-|false,true,staged,2|true|true,false|flush,0'
    expect(got).toBe(`${ex}|false,true,false,true|0,0,false,true,true`)
  })
})
