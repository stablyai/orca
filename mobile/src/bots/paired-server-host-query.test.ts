import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import {
  dropSharedHostListLoad,
  subscribeHostListLoadRevision
} from '../host-catalog/host-list-load-sharing'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { publishHostBots, readListedHostBotsForSource } from './host-bot-store'
import { phoneBotSchema } from './host-bots-operations'
import { botClientId, hostBotsKey } from './host-bots-read'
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

type FakeClient = ReturnType<typeof createFakeRpcClient>
type FakeReq = FakeClient['requests'][number]

async function runSeq(
  hostKey: string,
  client: FakeClient,
  onStatus: (r: FakeReq) => void,
  onServers?: (r: FakeReq) => void,
  wanted?: () => boolean
) {
  client.requests.length = 0
  const p = requestPairedServerHost(
    { hostKey, rpcClient: client, exec: 'local' },
    { fresh: true, wanted }
  )
  const s = client.requests.find((r) => r.method === 'status.get')
  if (s) {
    expect(client.requests.map((r) => r.method)).toEqual(['status.get'])
    onStatus(s)
  }
  let q: FakeReq | undefined
  for (let i = 0; i < 6 && !q; i++) {
    await Promise.resolve()
    q = client.requests.find((r) => r.method === 'pairedServerAsks.servers')
  }
  if (onServers && q) {
    onServers(q)
  }
  await p
  return mobilePairedServerHostStore.getEntry(hostKey)
}

describe('paired-server-host-query and Part 2a mobile plumbing', () => {
  beforeEach(() => {
    catalogRows.length = 0
    for (const k of mobilePairedServerHostStore.getSnapshot().keys()) {
      mobilePairedServerHostStore.deleteEntry(k)
    }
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
    let gen = 1
    const client = createFakeRpcClient({ getGeneration: () => gen, getLastConnectedAt: () => 100 })
    const key = hostBotsKey('host-mac')
    const [sK, sL] = [srv('env-k', 'K', 'key-k'), srv('env-l', 'L', 'key-l')]
    const sOk = (servers: (typeof sK)[]) => (r: FakeReq) =>
      r.resolve({ id: 's', ok: true, result: { servers } })
    const err = (code: string, message: string) => (r: FakeReq) =>
      r.resolve({ id: 'e', ok: false, error: { code, message } })
    const st = (id: string) => (r: FakeReq) => r.resolve(statusOk('Host A', id))
    const fail = (r: FakeReq) => r.reject(new Error('t'))
    const run = (onS: (r: FakeReq) => void, onP?: (r: FakeReq) => void, w?: () => boolean) =>
      runSeq(key, client, onS, onP, w)
    const entry = () => mobilePairedServerHostStore.getEntry(key)
    const ok = (c = client, inst?: string) =>
      isPairedSnapshotValid({ rpcClient: c, exec: 'local', installationId: inst }, entry())
    const reqs = () => client.requests.map((r) => r.method)

    const eA = await run(st('inst-a'), sOk([sK]))
    expect([eA?.read, eA?.complete, ok(client, 'inst-a'), ok(client, 'inst-x'), eA?.meta]).toEqual([
      { installationId: 'inst-a', servers: [sK] },
      true,
      true,
      false,
      {
        machineName: 'Host A',
        sourceId: botClientId(client),
        epoch: pairedHostEpoch(client, 'local')
      }
    ])
    let want = true
    gen = 2
    await run(
      (r) => ((want = false), st('inst-a')(r)),
      undefined,
      () => want
    )
    expect([reqs(), ok()]).toEqual([['status.get'], false])
    gen = 3
    await run(st('   '))
    expect(reqs()).toEqual(['status.get'])
    gen = 4
    const eU = await run(st('inst-old'), err('method_not_found', 'no'))
    gen = 5
    const eF = await run(st('inst-a'), err('forbidden', 'Method not available to mobile clients'))
    expect([eU?.complete, eF?.read]).toEqual([true, { installationId: 'inst-a', servers: [] }])
    gen = 6
    await run(st('inst-a'), sOk([sK, sL]))
    const sameEp = await run(st('inst-a'), fail)
    gen = 7
    const nextGen = await run(st('inst-a'), fail)
    const other = createFakeRpcClient({ getGeneration: () => 1, getLastConnectedAt: () => 200 })
    const swapped = await runSeq(key, other, st('inst-a'), fail)
    expect([sameEp?.read.servers, nextGen?.read.servers, swapped?.read.servers, ok()]).toEqual([
      [sK, sL],
      [],
      [],
      false
    ])
    const kept = entry()
    gen = 8
    await run((r) => ((gen = 9), st('inst-a')(r)))
    expect([reqs(), entry() === kept]).toEqual([['status.get'], true])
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
})
