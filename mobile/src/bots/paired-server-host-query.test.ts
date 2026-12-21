import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import {
  dropSharedHostListLoad,
  subscribeHostListLoadRevision
} from '../host-catalog/host-list-load-sharing'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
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
      id: profile.id,
      name: profile.name,
      personalName: profile.personalName,
      lastKnownMachineName: profile.lastKnownMachineName,
      endpoint: profile.endpoint,
      publicKeyB64: profile.publicKeyB64,
      lastConnected: profile.lastConnected,
      credentialStatus: 'ready',
      profile
    })

    const map = await loadPublicHostCatalog()
    const entry = map.get('host-mac')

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

  it('fetches pairing identity, degrades on method_not_found, and detects reconnects', async () => {
    let generation = 1
    const client = createFakeRpcClient({
      getGeneration: () => generation,
      getLastConnectedAt: () => 100
    })

    const pending = pairedServerHostQuery.fetch(client, { exec: 'local' }, {}, undefined, queryRead)
    const statusReq = client.requests.find((r) => r.method === 'status.get')
    const serversReq = client.requests.find((r) => r.method === 'pairedServerAsks.servers')
    statusReq?.resolve({
      id: '1',
      ok: true,
      result: {
        machineName: 'Mac Studio',
        hostDescriptor: { installationId: 'inst-mac' }
      }
    })
    serversReq?.resolve({
      id: '2',
      ok: true,
      result: {
        servers: [
          {
            environmentId: 'env-lin',
            serverName: 'Linux',
            serverKey: 'key-lin',
            access: 'allowed',
            supported: true
          }
        ]
      }
    })

    await expect(pending).resolves.toEqual({
      read: {
        installationId: 'inst-mac',
        servers: [
          {
            environmentId: 'env-lin',
            serverName: 'Linux',
            serverKey: 'key-lin',
            access: 'allowed',
            supported: true
          }
        ]
      },
      machineName: 'Mac Studio',
      complete: true
    })

    // Older hosts without pairedServerAsks.servers settle cleanly as complete with empty servers.
    const olderClient = createFakeRpcClient({
      getGeneration: () => 1,
      getLastConnectedAt: () => 200
    })
    const olderPending = pairedServerHostQuery.fetch(
      olderClient,
      { exec: 'local' },
      {},
      undefined,
      queryRead
    )
    olderClient.requests
      .find((r) => r.method === 'status.get')
      ?.resolve({
        id: '3',
        ok: true,
        result: { machineName: 'Old Mac', hostDescriptor: { installationId: 'inst-old' } }
      })
    olderClient.requests
      .find((r) => r.method === 'pairedServerAsks.servers')
      ?.resolve({ id: '4', ok: false, error: { code: 'method_not_found', message: 'unknown' } })

    await expect(olderPending).resolves.toEqual({
      read: { installationId: 'inst-old', servers: [] },
      machineName: 'Old Mac',
      complete: true
    })

    // Reconnect mid-flight throws ReadCrossedReconnectError.
    const reconnectClient = createFakeRpcClient({
      getGeneration: () => generation,
      getLastConnectedAt: () => 300
    })
    const reconnectPending = pairedServerHostQuery.fetch(
      reconnectClient,
      { exec: 'local' },
      {},
      undefined,
      queryRead
    )
    generation = 2
    reconnectClient.requests
      .find((r) => r.method === 'status.get')
      ?.resolve({ id: '5', ok: true, result: { hostDescriptor: { installationId: 'inst-mac' } } })
    reconnectClient.requests
      .find((r) => r.method === 'pairedServerAsks.servers')
      ?.resolve({ id: '6', ok: true, result: { servers: [] } })

    await expect(reconnectPending).rejects.toBeInstanceOf(ReadCrossedReconnectError)
  })

  it('plans cross-host sources using live connected flags and server key matching', () => {
    const macClient = createFakeRpcClient({ getState: () => 'connected' })
    const wslClient = createFakeRpcClient({ getState: () => 'reconnecting' })

    const serverTargets = buildRelayedServerTargets(
      'host-mac',
      macClient,
      [
        {
          hostId: 'runtime:env-lin',
          label: 'Linux Box',
          health: 'available',
          relay: 'ready',
          installationId: 'inst-lin'
        },
        {
          hostId: 'runtime:env-off',
          label: 'Sleepy Box',
          health: 'disconnected',
          relay: 'unavailable',
          installationId: 'inst-off'
        }
      ],
      false
    )
    expect(serverTargets.map((t) => [t.server, t.offline])).toEqual([
      ['env-lin', true],
      ['env-off', true]
    ])

    const onlineServerTargets = buildRelayedServerTargets(
      'host-mac',
      macClient,
      [
        {
          hostId: 'runtime:env-lin',
          label: 'Linux Box',
          health: 'available',
          relay: 'ready',
          installationId: 'inst-lin'
        },
        {
          hostId: 'runtime:env-off',
          label: 'Sleepy Box',
          health: 'disconnected',
          relay: 'unavailable',
          installationId: 'inst-off'
        }
      ],
      true
    )
    expect(onlineServerTargets.map((t) => [t.server, t.offline])).toEqual([
      ['env-lin', false],
      ['env-off', true]
    ])

    const catalogById = new Map<string, PublicHostCatalogEntry>([
      [
        'host-mac',
        {
          id: 'host-mac',
          name: 'Mac',
          personalName: 'My Mac',
          publicKeyB64: PUB_KEY_B64
        }
      ],
      [
        'host-wsl',
        {
          id: 'host-wsl',
          name: 'WSL',
          publicKeyB64: ''
        }
      ]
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
          read: {
            installationId: 'inst-mac',
            servers: [
              {
                environmentId: 'env-lin',
                serverName: 'Linux',
                serverKey: 'key-lin',
                access: 'allowed',
                supported: true
              }
            ]
          },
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
              {
                environmentId: 'env-wsl-mac',
                serverName: 'Mac',
                serverKey: PUB_KEY_FINGERPRINT,
                access: 'allowed',
                supported: true
              },
              {
                environmentId: 'env-wsl-lin',
                serverName: 'Linux',
                serverKey: 'key-lin',
                access: 'allowed',
                supported: true
              }
            ]
          },
          machineName: 'WSL Machine',
          complete: true
        }
      ]
    ])

    // Direct chat on host-mac: includes relayed server + paired client matched via publicKey fingerprint.
    const directSources = resolveMobileCrossHostSources({
      hostKey: hostBotsKey('host-mac'),
      pairedHostId: 'host-mac',
      activeEnvId: null,
      activeInstallId: 'inst-mac',
      serverTargets: onlineServerTargets,
      pairingTargets,
      snapshots,
      catalogById
    })
    expect(
      directSources.map((s) => [s.hostKey, s.server, s.client, s.hostLabel, s.offline])
    ).toEqual([
      [hostBotsKey('host-mac', 'runtime:env-lin'), 'env-lin', undefined, 'Linux Box', false],
      [hostBotsKey('host-mac', 'runtime:env-off'), 'env-off', undefined, 'Sleepy Box', true],
      [hostBotsKey('host-wsl'), undefined, 'inst-wsl', 'WSL Machine', false]
    ])

    // Relayed server chat on env-lin: omits serverTargets (no double-hop) and includes paired clients.
    const relayedSources = resolveMobileCrossHostSources({
      hostKey: hostBotsKey('host-mac', 'runtime:env-lin'),
      pairedHostId: 'host-mac',
      activeEnvId: 'env-lin',
      activeInstallId: 'inst-lin',
      serverTargets: onlineServerTargets,
      pairingTargets,
      snapshots,
      catalogById
    })
    expect(relayedSources.map((s) => [s.hostKey, s.server, s.client, s.hostLabel])).toEqual([
      [hostBotsKey('host-mac'), undefined, 'inst-mac', 'My Mac'],
      [hostBotsKey('host-wsl'), undefined, 'inst-wsl', 'WSL Machine']
    ])
  })
})
