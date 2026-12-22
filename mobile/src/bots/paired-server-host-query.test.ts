import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import {
  dropSharedHostListLoad,
  subscribeHostListLoadRevision
} from '../host-catalog/host-list-load-sharing'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { publishHostBots, readListedHostBotsForSource } from './host-bot-store'
import { phoneBotSchema } from './host-bots-operations'
import { botClientId, botListSource, hostBotsKey } from './host-bots-read'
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
vi.mock('../host-catalog/host-store', () => ({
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

  it('serializes status->servers, cancels via wanted/epoch, validates provenance, and handles errors', async () => {
    type Res = Parameters<ReturnType<typeof createFakeRpcClient>['requests'][number]['resolve']>[0]
    let [gen, want] = [0, true]
    const c = createFakeRpcClient({ getGeneration: () => gen, getLastConnectedAt: () => 100 })
    const [key, sK, sL] = [hostBotsKey('host-mac'), srv('env-k', 'K', 'k'), srv('env-l', 'L', 'l')]
    const ent = () => mobilePairedServerHostStore.getEntry(key)
    const run = async (
      id: string,
      res?: Res | Error,
      opt?: { x?: typeof c; w?: () => boolean; on?: () => void; same?: boolean }
    ) => {
      gen += opt?.same ? 0 : 1
      const x = opt?.x ?? c
      x.requests.length = 0
      const tgt = { hostKey: key, rpcClient: x, exec: 'local' as const }
      const p = requestPairedServerHost(tgt, { fresh: true, wanted: opt?.w })
      const s = x.requests.find((r) => r.method === 'status.get')
      if (s) {
        expect(x.requests.map((r) => r.method)).toEqual(['status.get'])
        opt?.on?.()
        s.resolve(statusOk('Host A', id))
      }
      for (let i = 0; i < 6; i++) {
        await Promise.resolve()
      }
      const q = x.requests.find((r) => r.method === 'pairedServerAsks.servers')
      if (q && res !== undefined) {
        void (res instanceof Error ? q.reject(res) : q.resolve(res))
      }
      await p
      return ent()
    }
    const ok = (x = c, installationId?: string) =>
      isPairedSnapshotValid({ rpcClient: x, exec: 'local', installationId }, ent())
    const reqs = () => c.requests.map((r) => r.method).join(',')
    const sv = (e?: ReturnType<typeof ent>) => e?.read.servers.length ?? -1
    const sOk = (servers: (typeof sK)[]) => rpcSuccess('s', { servers })
    const err = (code: string, message: string): Res => ({
      id: 'e',
      ok: false,
      error: { code, message }
    })

    const eA = await run('inst-a', sOk([sK]))
    const m = eA?.meta
    const aFlags = `${m?.machineName === 'Host A' && m.sourceId === botClientId(c)},${m?.epoch === pairedHostEpoch(c, 'local')},${eA?.complete},${ok(c, 'inst-a')},${ok(c, 'inst-x')}`
    expect(eA?.read).toEqual({ installationId: 'inst-a', servers: [sK] })
    await run('inst-a', undefined, { w: () => want, on: () => (want = false) })
    const r2 = `${reqs()}:${ok()}`
    await run('   ')
    const r3 = reqs()
    const eU = await run('inst-old', err('method_not_found', 'no'))
    const eF = await run('inst-a', err('forbidden', 'Method not available to mobile clients'))
    await run('inst-a', sOk([sK, sL]))
    const sameEp = await run('inst-a', new Error('t'), { same: true })
    const nextGen = await run('inst-a', new Error('t'))
    const other = createFakeRpcClient({ getGeneration: () => 1, getLastConnectedAt: () => 200 })
    const swapped = await run('inst-a', new Error('t'), { x: other, same: true })
    const kept = ent()
    await run('inst-a', undefined, { on: () => (gen += 1) })
    const out = `${aFlags}|${r2}|${r3}|${eU?.complete},${eF?.read.installationId},${sv(eF)}|${sv(sameEp)},${sv(nextGen)},${sv(swapped)},${ok()}|${reqs()}:${ent() === kept}`
    expect(out).toBe(
      'true,true,true,true,false|status.get:false|status.get|true,inst-a,0|2,0,0,false|status.get:true'
    )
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

    await requestPairedServerHost({
      hostKey: hostBotsKey('host-mac', 'runtime:env-lin'),
      rpcClient: noEnvelopeBridge,
      exec: 'runtime:env-lin'
    })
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

  it('evicts relay A->B mismatch, flushes populated->empty refresh, and prunes removed hosts', async () => {
    const [t, yes, noop] = [(_k: string, f?: string) => f ?? '', () => true, () => {}]
    const bot = (id: string, name: string) => phoneBotSchema.parse(makeTestBot({ id, name }))
    let [list1, gen] = [[bot('b1', 'One')], 1]
    const mac = createFakeRpcClient({ getState: () => 'connected', getGeneration: () => gen })
    const caps = [...RELAY_CAPS, BOTS_MOBILE_RUNTIME_CAPABILITY]
    const st = (id: string) => ({ capabilities: caps, ...statusOk('H', id).result })
    const hosts = [
      relayRow('runtime:env-1', 'E1', 'i1', true),
      { ...relayRow('runtime:env-a', 'EA', '', true), installationId: undefined }
    ]
    const base = mac.sendRequest.bind(mac)
    mac.sendRequest = (m, p, o) => {
      const [pr, ex] = [base(m, p, o), o?.envelope?.executionHost]
      const bots = ex === 'runtime:env-1' ? list1 : [bot('a1', 'A1')]
      const map: Record<string, unknown> = {
        'mobileRelay.hosts.list': { hosts },
        'status.get': st(ex === 'runtime:env-a' ? 'inst-a' : 'i1'),
        'bots.list': { bots, botsEnabled: true, hideBotCreatedWorkspaces: false },
        'bots.roster': { bots: [{ id: 'b1', specialty: 'Ops' }] }
      }
      mac.requests.at(-1)!.resolve(rpcSuccess('r', map[m] ?? { servers: [] }))
      return pr
    }
    const [feed, staged, rid] = [relayHostsFeed(mac), new Map<string, cp.StagedHost>(), Symbol()]
    const ps = mobilePairedServerHostStore
    cp.crossHostReader(rid)
    const rmKey = hostBotsKey('h-old')
    const args = [mac, mac, hostBotsKey('h-mac'), 'h-mac', null, 'inst-mac'] as const
    const src = await cp.resolveCrossHostTopology(args, [feed, RELAY_CAPS, [], rid], yes, noop)
    const t1 = src!.find((x) => x.server === 'env-1')!
    const tA = src!.find((x) => x.server === 'env-a')!
    await ps.request(rmKey, async () => ({ read: { installationId: 'i-old', servers: [] } }))
    await ps.request(tA.hostKey, async () => ({ read: { installationId: 'inst-a', servers: [] } }))
    const go = (x: typeof t1) => (
      cp.syncCachedHost(staged, x, feed, t),
      cp.fetchAndStageHost(staged, x, feed, () => t, yes)
    )
    const [f1, fA] = [await go(t1), await go(tA)]
    const nullW = !readListedHostBotsForSource(tA.hostKey, botListSource(tA.rpcClient), null)
    const offB = { ...tA, installationId: 'inst-b', offline: true }
    const ev = cp.syncCachedHost(staged, offB, feed, t)
    ;[list1, gen] = [[], 2]
    const emp = await go(t1)
    await cp.resolveCrossHostTopology(args, [feed, RELAY_CAPS, [], rid], yes, noop)
    const pr = `${Boolean(ps.getEntry(rmKey))},${Boolean(ps.getEntry(tA.hostKey))}`
    cp.crossHostReader(rid, null)
    const unm = `${ps.getSnapshot().size},${cp.remotePurposesCacheSizeForTests()}`
    const got = `${f1},${fA}|${nullW}|${ev.changed},${staged.has(tA.hostKey)}|${emp},${staged.get(t1.hostKey)?.mentionBots.length}|${pr}|${unm}`
    expect(got).toBe('staged,staged|true|true,false|flush,0|false,true|0,0')
  })
})
