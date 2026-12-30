import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { createScopedBotLookup } from '../../../../src/shared/bots/chats/bot-mention-targets'
import { makeTestBot } from '../../../../src/shared/bots/core/bot.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { loadHostCatalog } from '../../host-catalog/host-store'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { seedConnectionHostStatus } from '../../query/host-status-query'
import {
  RpcClientContext,
  type RpcClientContextValue
} from '../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import * as hbs from '../core/host-bot-store'
const { forgetHostBots, publishHostBots, readListedHostBotsForSource } = hbs
import { phoneBotSchema } from '../core/host-bots-operations'
import { botClientId, hostBotsKey } from '../core/host-bots-read'
import {
  fingerprintPublicKeyB64,
  loadPublicHostCatalog,
  mobilePairedServerHostStore,
  resolveMobileCrossHostSources,
  type HostTarget,
  type PairedServerHostSnapshot,
  type PublicHostCatalogEntry
} from './paired-server-host-query'
import { useMobileCrossHostMentions } from './use-mobile-cross-host-mentions'

const catalogRows = vi.hoisted((): HostCatalogEntry[] => [])
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: vi.fn(async () => catalogRows)
}))

const PUB_KEY_B64 = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
const PUB_KEY_FINGERPRINT = 'S7Bvjk46dxXSAdVz0KpCN2LlXavWGiwCJ4-lbMbSlOA'
const t: Translate = (_k, fb) => fb

function makeRpc(
  handlers: Record<string, (params: unknown, options?: SendRequestOptions) => unknown>
) {
  const methods: string[] = []
  const client = createFakeRpcClient({
    getLastConnectedAt: () => 1_700_000_000_000,
    getGeneration: () => 1
  })
  client.sendRequest = async (method, params, options) => {
    methods.push(method)
    const fn = handlers[method]
    if (!fn) {
      throw new Error(`unexpected rpc: ${method}`)
    }
    return rpcSuccess(method, await fn(params, options))
  }
  return { client, methods }
}

const catEntry = (id: string, name: string, publicKeyB64: string): PublicHostCatalogEntry => ({
  id,
  name,
  personalName: name,
  lastKnownMachineName: name,
  publicKeyB64
})

const macPairTarget = (rpcClient: RpcClient, offline = false): HostTarget => ({
  hostKey: hostBotsKey('host-mac'),
  pairedHostId: 'host-mac',
  exec: LOCAL_EXECUTION_HOST_ID,
  rpcClient,
  hostLabel: 'Brennan Mac',
  offline
})

const macServerTarget = (
  rpcClient: RpcClient,
  offline: boolean,
  installationId: string | null = 'inst-mac'
): HostTarget => ({
  hostKey: hostBotsKey('host-linux', 'runtime:env-mac'),
  pairedHostId: 'host-linux',
  exec: 'runtime:env-mac',
  rpcClient,
  installationId,
  server: 'env-mac',
  hostLabel: 'Brennan Mac',
  offline
})

const snap = (
  installationId: string,
  servers: { environmentId: string; serverKey: string; supported: boolean | null }[]
): PairedServerHostSnapshot => ({
  read: {
    installationId,
    servers: servers.map((s) => ({ ...s, serverName: 'Linux', access: null }))
  },
  machineName: 'Brennan Mac',
  complete: true
})

describe('paired-server-host-query and mobile plumbing', () => {
  beforeEach(() => {
    catalogRows.length = 0
    mobilePairedServerHostStore.prune(new Set())
    forgetHostBots(hostBotsKey('host-mac'))
    forgetHostBots(hostBotsKey('host-linux', 'runtime:env-mac'))
    forgetHostBots(hostBotsKey('host-linux', 'runtime:env-win'))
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

  it('resolves direct client identity via verified fingerprint with safe fallbacks and rejects mismatches', async () => {
    const macRpc = createFakeRpcClient()
    const linuxRpc = createFakeRpcClient()
    const macKey = hostBotsKey('host-mac')
    const maskedCat = new Map([
      ['host-linux', catEntry('host-linux', 'Linux', 'held-by-the-app')],
      ['host-mac', catEntry('host-mac', 'Brennan Mac', '')]
    ])
    const base: Parameters<typeof resolveMobileCrossHostSources>[0] = {
      hostKey: hostBotsKey('host-linux'),
      pairedHostId: 'host-linux',
      activeEnvId: null,
      activeInstallId: 'inst-linux',
      serverTargets: [],
      pairingTargets: [macPairTarget(macRpc)],
      snapshots: new Map([
        [
          macKey,
          snap('inst-mac', [
            { environmentId: 'env-linux', serverKey: PUB_KEY_FINGERPRINT, supported: true }
          ])
        ]
      ]),
      catalogById: maskedCat
    }

    // Verified fingerprint matches even with masked catalog and empty Mac relay snapshot.
    const verified = resolveMobileCrossHostSources({
      ...base,
      activePeerFingerprint: PUB_KEY_FINGERPRINT
    })
    expect(verified).toMatchObject([
      { hostKey: macKey, client: 'inst-mac', server: undefined, offline: false }
    ])

    // Wrong fingerprint or unsupported pairing returns empty (never falls back over a provided fingerprint).
    expect(resolveMobileCrossHostSources({ ...base, activePeerFingerprint: 'wrong-fp' })).toEqual(
      []
    )
    expect(
      resolveMobileCrossHostSources({
        ...base,
        activePeerFingerprint: PUB_KEY_FINGERPRINT,
        snapshots: new Map([
          [
            macKey,
            snap('inst-mac', [
              { environmentId: 'env-linux', serverKey: PUB_KEY_FINGERPRINT, supported: false }
            ])
          ]
        ])
      })
    ).toEqual([])

    // Absent fingerprint falls back to native catalog publicKeyB64.
    const nativeCat = new Map([
      ['host-linux', catEntry('host-linux', 'Linux', PUB_KEY_B64)],
      ['host-mac', catEntry('host-mac', 'Brennan Mac', '')]
    ])
    expect(resolveMobileCrossHostSources({ ...base, catalogById: nativeCat })).toMatchObject([
      { hostKey: macKey, client: 'inst-mac' }
    ])

    // Absent fingerprint + masked catalog falls back to populated Mac relay snapshot by activeInstallId.
    const seededMac = makeRpc({
      'mobileRelay.hosts.list': () => ({
        hosts: [
          {
            hostId: 'runtime:env-linux',
            label: 'Linux',
            health: 'available',
            relay: 'ready',
            installationId: 'inst-linux'
          } satisfies MobileRelayHost
        ]
      })
    })
    await relayHostsFeed(seededMac.client).readAll()
    expect(
      resolveMobileCrossHostSources({ ...base, pairingTargets: [macPairTarget(seededMac.client)] })
    ).toMatchObject([{ hostKey: macKey, client: 'inst-mac' }])

    // Relayed chat (Linux through Mac) uses Mac's environment pairing and omits serverTargets.
    const relayed = resolveMobileCrossHostSources({
      ...base,
      hostKey: hostBotsKey('host-mac', 'runtime:env-linux'),
      pairedHostId: 'host-mac',
      activeEnvId: 'env-linux',
      activePeerFingerprint: 'ignored-in-relayed-chat',
      serverTargets: [macServerTarget(linuxRpc, false)],
      pairingTargets: [macPairTarget(macRpc)]
    })
    expect(relayed).toMatchObject([{ hostKey: macKey, client: 'inst-mac', server: undefined }])
  })

  it('prefers live connected client over offline duplicate server without disturbing live or offline-only server priority', () => {
    const linuxRpc = createFakeRpcClient()
    const macRpc = createFakeRpcClient()
    const macKey = hostBotsKey('host-mac')
    const catalogById = new Map([
      ['host-linux', catEntry('host-linux', 'Linux', 'held-by-the-app')],
      ['host-mac', catEntry('host-mac', 'Brennan Mac', '')]
    ])
    const snapshots = new Map([
      [
        macKey,
        snap('inst-mac', [
          { environmentId: 'env-linux', serverKey: PUB_KEY_FINGERPRINT, supported: true }
        ])
      ]
    ])
    const run = (serverTargets: HostTarget[], pairingTargets: HostTarget[]) =>
      resolveMobileCrossHostSources({
        hostKey: hostBotsKey('host-linux'),
        pairedHostId: 'host-linux',
        activeEnvId: null,
        activeInstallId: 'inst-linux',
        activePeerFingerprint: PUB_KEY_FINGERPRINT,
        serverTargets,
        pairingTargets,
        snapshots,
        catalogById
      })

    const summary = (targets: HostTarget[]) =>
      targets.map(({ hostKey, server, client, offline }) => ({ hostKey, server, client, offline }))

    // Direct Linux with ready Mac relay only.
    expect(summary(run([macServerTarget(linuxRpc, false)], []))).toEqual([
      {
        hostKey: hostBotsKey('host-linux', 'runtime:env-mac'),
        server: 'env-mac',
        client: undefined,
        offline: false
      }
    ])
    // Both routes live -> server wins.
    expect(
      summary(run([macServerTarget(linuxRpc, false)], [macPairTarget(macRpc, false)]))
    ).toEqual([
      {
        hostKey: hostBotsKey('host-linux', 'runtime:env-mac'),
        server: 'env-mac',
        client: undefined,
        offline: false
      }
    ])
    // Offline server duplicate + connected supported client -> live client wins once.
    expect(summary(run([macServerTarget(linuxRpc, true)], [macPairTarget(macRpc, false)]))).toEqual(
      [{ hostKey: macKey, server: undefined, client: 'inst-mac', offline: false }]
    )
    // Offline server + offline client -> offline server stays (offline client never suppresses offline server).
    expect(summary(run([macServerTarget(linuxRpc, true)], [macPairTarget(macRpc, true)]))).toEqual([
      {
        hostKey: hostBotsKey('host-linux', 'runtime:env-mac'),
        server: 'env-mac',
        client: undefined,
        offline: true
      }
    ])
    // Offline server without installationId is never suppressed by a connected client.
    expect(
      summary(run([macServerTarget(linuxRpc, true, null)], [macPairTarget(macRpc, false)]))
    ).toEqual([
      {
        hostKey: hostBotsKey('host-linux', 'runtime:env-mac'),
        server: 'env-mac',
        client: undefined,
        offline: true
      },
      { hostKey: macKey, server: undefined, client: 'inst-mac', offline: false }
    ])
  })

  it('discovers verified Mac client on app page with masked catalog, preserves local/paused/sibling isolation, and refreshes on reconnect', async () => {
    const devexBot = phoneBotSchema.parse(makeTestBot({ id: 'bot-devex', name: 'Brennan devex' }))
    const pausedBot = phoneBotSchema.parse(
      makeTestBot({ id: 'bot-paused', name: 'Paused', paused: true })
    )
    const siblingBot = phoneBotSchema.parse(makeTestBot({ id: 'bot-shared', name: 'Mac Shared' }))
    const winBot = phoneBotSchema.parse(makeTestBot({ id: 'bot-win', name: 'Win Bot' }))
    const linuxOfflineRelay: MobileRelayHost = {
      hostId: 'runtime:env-mac',
      label: 'Brennan Mac',
      health: 'disconnected',
      relay: 'unavailable',
      installationId: 'inst-mac'
    }
    const winOfflineRelay: MobileRelayHost = {
      hostId: 'runtime:env-win',
      label: 'Windows',
      health: 'disconnected',
      relay: 'unavailable',
      installationId: 'inst-win'
    }
    let linuxRelays: MobileRelayHost[] = [linuxOfflineRelay, winOfflineRelay]
    let nextRelayListPromise: (() => Promise<MobileRelayHost[]>) | null = null
    const makeLinux = (inst: string) => {
      const rpc = makeRpc({
        'mobileRelay.hosts.list': async () => {
          const pending = nextRelayListPromise
          nextRelayListPromise = null
          return { hosts: pending ? await pending() : linuxRelays }
        },
        'status.get': (_params, options) =>
          options?.envelope?.executionHost === 'runtime:env-mac'
            ? {
                machineName: 'Brennan Mac',
                capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
                hostDescriptor: { installationId: 'inst-mac' }
              }
            : {
                capabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
                hostDescriptor: { installationId: inst }
              },
        'pairedServerAsks.servers': () => ({ servers: [] }),
        'bots.list': (_params, options) => {
          if (options?.envelope?.executionHost !== 'runtime:env-mac') {
            throw new Error('unexpected non-relayed bots.list')
          }
          return { botsEnabled: true, bots: [devexBot] }
        },
        'bots.roster': (_params, options) => {
          if (options?.envelope?.executionHost !== 'runtime:env-mac') {
            throw new Error('unexpected non-relayed bots.roster')
          }
          return { bots: [{ id: 'bot-devex', specialty: 'Desktop devex' }] }
        }
      })
      let linuxState: 'connected' | 'disconnected' = 'connected'
      const rawPush = rpc.client.pushState
      rpc.client.getState = () => linuxState
      rpc.client.pushState = (next) => {
        linuxState = next === 'connected' ? 'connected' : 'disconnected'
        rawPush(next)
      }
      seedConnectionHostStatus(rpc.client, {
        capabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
        hostDescriptor: { installationId: inst }
      })
      return rpc
    }
    const makeMac = (inst: string, serverKey: string, bots = [devexBot, pausedBot, siblingBot]) =>
      makeRpc({
        'status.get': () => ({
          machineName: 'Brennan Mac',
          capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
          hostDescriptor: { installationId: inst }
        }),
        'pairedServerAsks.servers': () => ({
          servers: [
            {
              environmentId: 'env-linux',
              serverName: 'Linux',
              serverKey,
              access: null,
              supported: true
            }
          ]
        }),
        'bots.list': () => ({ botsEnabled: true, bots }),
        'bots.roster': () => ({ bots: [{ id: 'bot-devex', specialty: 'Desktop devex' }] })
      })

    const linux1 = makeLinux('inst-linux')
    const mac1 = makeMac('inst-mac', PUB_KEY_FINGERPRINT)
    catalogRows.push(
      {
        ...catEntry('host-linux', 'Linux', 'held-by-the-app'),
        endpoint: '',
        lastConnected: 0,
        credentialStatus: 'ready',
        profile: null
      },
      {
        ...catEntry('host-mac', 'Brennan Mac', ''),
        endpoint: '',
        lastConnected: 0,
        credentialStatus: 'ready',
        profile: null
      }
    )

    let allClients: ReturnType<RpcClientContextValue['getAllClients']> = [
      { hostId: 'host-linux', client: linux1.client, pairedPeerFingerprint: PUB_KEY_FINGERPRINT },
      { hostId: 'host-mac', client: mac1.client }
    ]
    const acquire = vi.fn(() => null)
    const allListeners = new Set<() => void>()
    const hostStates = new Map<string, 'connected' | 'disconnected'>([
      ['host-linux', 'connected'],
      ['host-mac', 'connected']
    ])
    const rpcCtx: RpcClientContextValue = {
      acquire,
      release: () => {},
      releaseAndCloseIfUnused: () => {},
      closeIfUnused: () => {},
      forceReconnect: null,
      refreshHostClient: () => {},
      forgetHostClient: () => {},
      disconnectHostClient: () => {},
      getState: (hostId: string) => hostStates.get(hostId) ?? 'connected',
      hasPendingAcquisition: () => false,
      getKnownState: (hostId: string) => hostStates.get(hostId) ?? 'connected',
      isUserDisconnected: () => false,
      getExistingClient: () => null,
      getClientId: () => null,
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => null,
      getActivePath: () => 'lan',
      getPendingPath: () => null,
      isPairingRejected: () => false,
      getRelayHostReachability: () => 'connecting',
      getAllClients: () => allClients,
      subscribeAllHosts: (fn: () => void) => (
        allListeners.add(fn),
        () => void allListeners.delete(fn)
      ),
      subscribeHostState: () => () => {},
      primeHosts: () => {}
    }

    let latest!: ReturnType<typeof useMobileCrossHostMentions>
    function Harness(props: { client: RpcClient }) {
      latest = useMobileCrossHostMentions({
        open: true,
        enabled: true,
        client: props.client,
        hostKey: hostBotsKey('host-linux'),
        pairedHostId: 'host-linux',
        t
      })
      return null
    }

    const flush = async () => {
      for (let i = 0; i < 4; i++) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0))
        })
      }
    }

    let root!: ReturnType<typeof create>
    await act(async () => {
      root = create(
        createElement(
          RpcClientContext.Provider,
          { value: rpcCtx },
          createElement(Harness, { client: linux1.client })
        )
      )
    })
    await flush()

    expect(latest.entries).toHaveLength(1)
    expect(
      latest.bots.map((b) => ({
        id: b.id,
        name: b.name,
        paused: b.paused,
        client: b.client,
        server: b.server,
        hostOffline: b.hostOffline
      }))
    ).toEqual([
      {
        id: 'bot-devex',
        name: 'Brennan devex',
        paused: false,
        client: 'inst-mac',
        server: undefined,
        hostOffline: false
      },
      {
        id: 'bot-paused',
        name: 'Paused',
        paused: true,
        client: 'inst-mac',
        server: undefined,
        hostOffline: false
      },
      {
        id: 'bot-shared',
        name: 'Mac Shared',
        paused: false,
        client: 'inst-mac',
        server: undefined,
        hostOffline: false
      }
    ])
    // Local purpose match and same-ID sibling stay isolated across scopes.
    const localShared = {
      ...latest.bots[2],
      key: `${hostBotsKey('host-linux')}\0bot-shared`,
      name: 'Linux Shared',
      purpose: 'Talk to devex',
      client: undefined
    }
    const lookup = createScopedBotLookup(new Map([['bot-shared', localShared]]), latest.slices)
    expect(lookup('bot-shared')?.purpose).toBe('Talk to devex')
    expect(lookup('bot-shared', undefined, 'inst-mac')?.name).toBe('Mac Shared')
    expect(lookup('bot-devex', undefined, 'inst-mac')?.name).toBe('Brennan devex')
    // Zero host acquisitions and zero extra RPCs (offline outbound Mac server never fetched).
    expect(acquire).not.toHaveBeenCalled()
    expect(linux1.methods).toEqual(['mobileRelay.hosts.list', 'pairedServerAsks.servers'])
    expect(mac1.methods).toEqual([
      'status.get',
      'pairedServerAsks.servers',
      'bots.list',
      'bots.roster'
    ])

    const botScopes = (id: string) =>
      latest.bots
        .filter((b) => b.id === id)
        .map(({ client, server, hostOffline }) => ({ client, server, hostOffline }))
    const holdCatalog = () => {
      let release!: () => void
      vi.mocked(loadHostCatalog).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(catalogRows)
          })
      )
      return () => release()
    }

    // Deferred refresh with cached relay bots: live client stays unique before and after catalog settles,
    // while unrelated offline relay rows remain visible.
    await act(async () => {
      publishHostBots(
        hostBotsKey('host-linux', 'runtime:env-mac'),
        { bots: [devexBot], hideBotCreated: false },
        botClientId(linux1.client),
        'inst-mac',
        'prior'
      )
      publishHostBots(
        hostBotsKey('host-linux', 'runtime:env-win'),
        { bots: [winBot], hideBotCreated: false },
        botClientId(linux1.client),
        'inst-win',
        'prior'
      )
    })
    let releaseCatalog = holdCatalog()
    await act(async () => {
      allListeners.forEach((fn) => fn())
    })
    await flush()
    expect(botScopes('bot-devex')).toEqual([
      { client: 'inst-mac', server: undefined, hostOffline: false }
    ])
    expect(botScopes('bot-win')).toEqual([
      { client: undefined, server: 'env-win', hostOffline: true }
    ])
    await act(async () => {
      releaseCatalog()
    })
    await flush()
    expect(botScopes('bot-devex')).toEqual([
      { client: 'inst-mac', server: undefined, hostOffline: false }
    ])
    expect(botScopes('bot-win')).toEqual([
      { client: undefined, server: 'env-win', hostOffline: true }
    ])

    // Disconnecting the client restores the offline-only server fallback without exposing a duplicate.
    hostStates.set('host-mac', 'disconnected')
    releaseCatalog = holdCatalog()
    await act(async () => {
      allListeners.forEach((fn) => fn())
    })
    await flush()
    expect(botScopes('bot-devex')).toEqual([
      { client: undefined, server: 'env-mac', hostOffline: true }
    ])
    await act(async () => {
      releaseCatalog()
    })
    await flush()
    expect(botScopes('bot-devex')).toEqual([
      { client: undefined, server: 'env-mac', hostOffline: true }
    ])

    // Reconnecting the client restores live client priority.
    hostStates.set('host-mac', 'connected')
    await act(async () => {
      allListeners.forEach((fn) => fn())
    })
    await flush()
    expect(botScopes('bot-devex')).toEqual([
      { client: 'inst-mac', server: undefined, hostOffline: false }
    ])

    // Early callback #1 (while relay feed re-reads after reconnect) keeps live client unique,
    // and server recovery online takes server priority before and after catalog settles.
    let releaseRelayList!: (hosts: MobileRelayHost[]) => void
    nextRelayListPromise = () =>
      new Promise((resolve) => {
        releaseRelayList = resolve
      })
    releaseCatalog = holdCatalog()
    await act(async () => {
      linux1.client.pushState('disconnected')
      linux1.client.pushState('connected')
    })
    await flush()
    expect(relayHostsFeed(linux1.client).getAllSnapshot()).toBeNull()
    expect(botScopes('bot-devex')).toEqual([
      { client: 'inst-mac', server: undefined, hostOffline: false }
    ])
    expect(botScopes('bot-win')).toEqual([
      { client: undefined, server: 'env-win', hostOffline: true }
    ])

    const linuxOnlineRelay: MobileRelayHost = {
      ...linuxOfflineRelay,
      health: 'available',
      relay: 'ready'
    }
    linuxRelays = [linuxOnlineRelay, winOfflineRelay]
    await act(async () => {
      releaseRelayList(linuxRelays)
    })
    await flush()
    expect(botScopes('bot-devex')).toEqual([
      { client: undefined, server: 'env-mac', hostOffline: false }
    ])
    await act(async () => {
      releaseCatalog()
    })
    await flush()
    expect(botScopes('bot-devex')).toEqual([
      { client: undefined, server: 'env-mac', hostOffline: false }
    ])
    linuxRelays = [linuxOfflineRelay]

    // Reconnect with a different Linux client/fingerprint drops old Mac match, then matches a reconnected Mac client.
    const linux2 = makeLinux('inst-linux')
    const newFp = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
    allClients = [
      { hostId: 'host-linux', client: linux2.client, pairedPeerFingerprint: newFp },
      { hostId: 'host-mac', client: mac1.client }
    ]
    await act(async () => {
      root.update(
        createElement(
          RpcClientContext.Provider,
          { value: rpcCtx },
          createElement(Harness, { client: linux2.client })
        )
      )
    })
    await flush()
    expect(latest.bots).toEqual([])

    const mac2 = makeMac('inst-mac-2', newFp, [devexBot])
    allClients = [
      { hostId: 'host-linux', client: linux2.client, pairedPeerFingerprint: newFp },
      { hostId: 'host-mac', client: mac2.client }
    ]
    await act(async () => {
      allListeners.forEach((fn) => fn())
    })
    await flush()
    expect(
      latest.bots.map(({ id, client, server, hostOffline }) => ({
        id,
        client,
        server,
        hostOffline
      }))
    ).toEqual([{ id: 'bot-devex', client: 'inst-mac-2', server: undefined, hostOffline: false }])

    await act(async () => {
      root.unmount()
    })
  })
})
