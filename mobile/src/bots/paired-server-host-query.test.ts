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
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { publishHostBots, readListedHostBotsForSource } from './host-bot-store'
import { phoneBotSchema } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'
import {
  buildPairingTargets,
  buildRelayedServerTargets,
  fingerprintPublicKeyB64,
  loadPublicHostCatalog,
  pairedServerHostQuery,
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
const queryRead = { live: false, previousFromStore: false, hostId: 'host-mac' }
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

async function runFetch(
  client: ReturnType<typeof createFakeRpcClient>,
  prev: PairedServerHostSnapshot | undefined,
  onStatus: (req: ReturnType<typeof createFakeRpcClient>['requests'][number]) => void,
  onServers: (req: ReturnType<typeof createFakeRpcClient>['requests'][number]) => void
) {
  client.requests.length = 0
  const pending = pairedServerHostQuery.fetch(client, { exec: 'local' }, {}, prev, queryRead)
  onStatus(client.requests.find((r) => r.method === 'status.get')!)
  for (
    let i = 0;
    i < 6 && !client.requests.some((r) => r.method === 'pairedServerAsks.servers');
    i++
  ) {
    await Promise.resolve()
  }
  onServers(client.requests.find((r) => r.method === 'pairedServerAsks.servers')!)
  return pending
}

describe('paired-server-host-query and Part 2a mobile plumbing', () => {
  beforeEach(() => {
    catalogRows.length = 0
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

  it('fetches pairing identity, handles partial failures/forbidden safely, and detects reconnects', async () => {
    let generation = 1
    let lastConnectedAt = 100
    const client = createFakeRpcClient({
      getGeneration: () => generation,
      getLastConnectedAt: () => lastConnectedAt
    })
    const serverK = srv('env-k', 'Server K', 'key-k')
    const serverL = srv('env-l', 'Server L', 'key-l')
    const cachedA = await runFetch(
      client,
      undefined,
      (r) => r.resolve(statusOk('Host A', 'inst-a')),
      (r) => r.resolve({ id: '2', ok: true, result: { servers: [serverK] } })
    )
    const snap = (
      installationId: string | null,
      servers: PairedServerHostSnapshot['read']['servers'],
      machineName: string | null,
      complete: boolean,
      sourceId: unknown = cachedA.sourceId
    ) => ({ read: { installationId, servers }, machineName, complete, sourceId })
    expect(cachedA).toEqual(snap('inst-a', [serverK], 'Host A', true, expect.any(Number)))

    // Older hosts returning method_not_found or forbidden settle complete with empty servers.
    generation = 2
    lastConnectedAt = 200
    await expect(
      runFetch(
        client,
        cachedA,
        (r) => r.resolve(statusOk('Old Mac', 'inst-old')),
        (r) => r.resolve({ id: '3', ok: false, error: { code: 'method_not_found', message: 'no' } })
      )
    ).resolves.toEqual(snap('inst-old', [], 'Old Mac', true))

    generation = 3
    lastConnectedAt = 300
    await expect(
      runFetch(
        client,
        cachedA,
        (r) => r.resolve(statusOk('Old Mac', 'inst-a')),
        (r) =>
          r.resolve({
            id: '4',
            ok: false,
            error: { code: 'forbidden', message: 'Method not available to mobile clients' }
          })
      )
    ).resolves.toEqual(snap('inst-a', [], 'Old Mac', true))

    // Cloned prev (as after TanStack replaceEqualDeep) retains [A,B] on same-client servers failure.
    generation = 4
    lastConnectedAt = 400
    const cachedAB = await runFetch(
      client,
      cachedA,
      (r) => r.resolve(statusOk('Host A', 'inst-a')),
      (r) => r.resolve({ id: '4b', ok: true, result: { servers: [serverK, serverL] } })
    )
    expect(cachedAB).toEqual(snap('inst-a', [serverK, serverL], 'Host A', true))
    generation = 5
    lastConnectedAt = 500
    await expect(
      runFetch(
        client,
        { ...cachedAB },
        (r) => r.resolve(statusOk('Host A', 'inst-a')),
        (r) => r.reject(new Error('timeout'))
      )
    ).resolves.toEqual(snap('inst-a', [serverK, serverL], 'Host A', false))

    // Partial failure dir 1: status B + servers timeout drops A's cached servers.
    generation = 6
    lastConnectedAt = 600
    await expect(
      runFetch(
        client,
        cachedAB,
        (r) => r.resolve(statusOk('Host B', 'inst-b')),
        (r) => r.reject(new Error('timeout'))
      )
    ).resolves.toEqual(snap('inst-b', [], 'Host B', false))

    // Partial failure dir 2: status timeout + fresh servers drops unconfirmed old identity and servers.
    generation = 7
    lastConnectedAt = 700
    await expect(
      runFetch(
        client,
        cachedAB,
        (r) => r.reject(new Error('timeout')),
        (r) => r.resolve({ id: '5', ok: true, result: { servers: [srv('env-b', 'B', 'key-b')] } })
      )
    ).resolves.toEqual(snap(null, [], null, false))

    // Client replacement drops cached servers even with a cloned prev and same installation id.
    const replacedClient = createFakeRpcClient({
      getGeneration: () => 1,
      getLastConnectedAt: () => 800
    })
    const replaced = await runFetch(
      replacedClient,
      { ...cachedAB },
      (r) => r.resolve(statusOk('Host A', 'inst-a')),
      (r) => r.reject(new Error('timeout'))
    )
    expect(replaced).toEqual(snap('inst-a', [], 'Host A', false, expect.any(Number)))
    expect(replaced.sourceId).not.toBe(cachedAB.sourceId)

    // Reconnect mid-flight throws ReadCrossedReconnectError.
    generation = 8
    lastConnectedAt = 900
    const reconnectPending = runFetch(
      client,
      undefined,
      (r) => {
        generation = 9
        r.resolve(statusOk('Host A', 'inst-a'))
      },
      (r) => r.resolve({ id: '6', ok: true, result: { servers: [] } })
    )
    await expect(reconnectPending).rejects.toBeInstanceOf(ReadCrossedReconnectError)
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

    await expect(
      pairedServerHostQuery.fetch(
        noEnvelopeBridge,
        { exec: 'runtime:env-lin' },
        {},
        undefined,
        queryRead
      )
    ).rejects.toThrow('paired_server_host_unreadable')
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
