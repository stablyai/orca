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

const relayHost = (
  env: string,
  label: string,
  installationId: string,
  online = false
): MobileRelayHost => ({
  hostId: `runtime:${env}`,
  label,
  health: online ? 'available' : 'disconnected',
  relay: online ? 'ready' : 'unavailable',
  installationId
})
const MAC_OFFLINE_RELAY = relayHost('env-mac', 'Brennan Mac', 'inst-mac')
const MAC_ONLINE_RELAY = relayHost('env-mac', 'Brennan Mac', 'inst-mac', true)
const WIN_OFFLINE_RELAY = relayHost('env-win', 'Windows', 'inst-win')

const seedMaskedCatalog = () => {
  const row = (id: string, name: string, key: string): HostCatalogEntry => ({
    ...catEntry(id, name, key),
    endpoint: '',
    lastConnected: 0,
    credentialStatus: 'ready',
    profile: null
  })
  catalogRows.push(
    row('host-linux', 'Linux', 'held-by-the-app'),
    row('host-mac', 'Brennan Mac', '')
  )
}

const flushAct = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

const runAndFlush = async (fn: () => void) => {
  await act(async () => {
    fn()
  })
  await flushAct()
}

const reconnectRpc = (client: ReturnType<typeof makeRpc>['client']) =>
  runAndFlush(() => {
    client.pushState('disconnected')
    client.pushState('connected')
  })

const botScopesOf = (latest: ReturnType<typeof useMobileCrossHostMentions>, id: string) =>
  latest.bots
    .filter((b) => b.id === id)
    .map(({ client, server, hostOffline }) => ({ client, server, hostOffline }))

const botRowsOf = (latest: ReturnType<typeof useMobileCrossHostMentions>, withPurpose = false) =>
  latest.bots.map(({ id, client, server, hostOffline, purpose }) =>
    withPurpose ? { id, client, server, hostOffline, purpose } : { id, client, server, hostOffline }
  )

async function mountMentions(rpcCtx: RpcClientContextValue, initialClient: RpcClient) {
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
  const render = (client: RpcClient) =>
    createElement(RpcClientContext.Provider, { value: rpcCtx }, createElement(Harness, { client }))
  let root!: ReturnType<typeof create>
  await runAndFlush(() => void (root = create(render(initialClient))))
  return {
    latest: () => latest,
    botScopes: (id: string) => botScopesOf(latest, id),
    botRows: (withPurpose = false) => botRowsOf(latest, withPurpose),
    update: (client: RpcClient) => runAndFlush(() => root.update(render(client))),
    unmount: () => act(async () => void root.unmount())
  }
}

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

function makeHookRpcCtx(
  getAllClients: () => ReturnType<RpcClientContextValue['getAllClients']>,
  hostStates: Map<string, 'connected' | 'disconnected'>
) {
  const [acquire, allListeners] = [vi.fn(() => null), new Set<() => void>()]
  const [noop, no, nil] = [() => {}, () => false, () => null]
  const state = (hostId: string) => hostStates.get(hostId) ?? 'connected'
  const rpcCtx: RpcClientContextValue = {
    acquire,
    release: noop,
    releaseAndCloseIfUnused: noop,
    closeIfUnused: noop,
    forceReconnect: null,
    refreshHostClient: noop,
    forgetHostClient: noop,
    disconnectHostClient: noop,
    getState: state,
    hasPendingAcquisition: no,
    getKnownState: state,
    isUserDisconnected: no,
    getExistingClient: nil,
    getClientId: nil,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: nil,
    getActivePath: () => 'lan',
    getPendingPath: nil,
    isPairingRejected: no,
    getRelayHostReachability: () => 'connecting',
    getAllClients,
    subscribeAllHosts: (fn: () => void) => (
      allListeners.add(fn),
      () => void allListeners.delete(fn)
    ),
    subscribeHostState: () => noop,
    primeHosts: noop
  }
  return { rpcCtx, acquire, allListeners }
}

const pairedLinuxEntry = (serverKey = PUB_KEY_FINGERPRINT) => ({
  environmentId: 'env-linux',
  serverName: 'Linux',
  serverKey,
  access: null,
  supported: true
})

function makeLinuxRelayRpc(
  inst: string,
  devexBot: ReturnType<typeof phoneBotSchema.parse>,
  readRelays: () => Promise<MobileRelayHost[]>
) {
  const isMac = (o?: SendRequestOptions) => o?.envelope?.executionHost === 'runtime:env-mac'
  const rpc = makeRpc({
    'mobileRelay.hosts.list': async () => ({ hosts: await readRelays() }),
    'status.get': (_p, o) =>
      isMac(o)
        ? {
            machineName: 'Brennan Mac',
            capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
            hostDescriptor: { installationId: 'inst-mac' }
          }
        : {
            capabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
            hostDescriptor: { installationId: inst }
          },
    'pairedServerAsks.servers': (_p, o) => ({ servers: isMac(o) ? [pairedLinuxEntry()] : [] }),
    'bots.list': (_p, o) => {
      if (!isMac(o)) {
        throw new Error('unexpected non-relayed bots.list')
      }
      return { botsEnabled: true, bots: [devexBot] }
    },
    'bots.roster': (_p, o) => {
      if (!isMac(o)) {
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

const testBot = (id: string, name: string, paused = false) =>
  phoneBotSchema.parse(makeTestBot({ id, name, paused }))

const botReadCalls = (methods: readonly string[], from: number) =>
  methods.slice(from).filter((m) => m === 'bots.list' || m === 'bots.roster')

const connectedStates = () =>
  new Map<string, 'connected' | 'disconnected'>([
    ['host-linux', 'connected'],
    ['host-mac', 'connected']
  ])

const makeMacPairRpc = (
  inst: string | (() => string),
  serverKey: string,
  bots:
    | ReturnType<typeof phoneBotSchema.parse>[]
    | (() => ReturnType<typeof phoneBotSchema.parse>[]),
  roster: () => { id: string; specialty: string }[] = () => [
    { id: 'bot-devex', specialty: 'Desktop devex' }
  ]
) =>
  makeRpc({
    'status.get': () => ({
      machineName: 'Brennan Mac',
      capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
      hostDescriptor: { installationId: typeof inst === 'function' ? inst() : inst }
    }),
    'pairedServerAsks.servers': () => ({ servers: [pairedLinuxEntry(serverKey)] }),
    'bots.list': () => ({ botsEnabled: true, bots: typeof bots === 'function' ? bots() : bots }),
    'bots.roster': () => ({ bots: roster() })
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
        hosts: [relayHost('env-linux', 'Linux', 'inst-linux', true)]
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
    const srvRow = (offline: boolean) => ({
      hostKey: hostBotsKey('host-linux', 'runtime:env-mac'),
      server: 'env-mac',
      client: undefined,
      offline
    })
    const macRow = { hostKey: macKey, server: undefined, client: 'inst-mac', offline: false }

    // Direct Linux with ready Mac relay only.
    expect(summary(run([macServerTarget(linuxRpc, false)], []))).toEqual([srvRow(false)])
    // Both routes live -> server wins.
    expect(
      summary(run([macServerTarget(linuxRpc, false)], [macPairTarget(macRpc, false)]))
    ).toEqual([srvRow(false)])
    // Offline server duplicate + connected supported client -> live client wins once.
    expect(summary(run([macServerTarget(linuxRpc, true)], [macPairTarget(macRpc, false)]))).toEqual(
      [macRow]
    )
    // Offline server + offline client -> offline server stays (offline client never suppresses offline server).
    expect(summary(run([macServerTarget(linuxRpc, true)], [macPairTarget(macRpc, true)]))).toEqual([
      srvRow(true)
    ])
    // Offline server without installationId is never suppressed by a connected client.
    expect(
      summary(run([macServerTarget(linuxRpc, true, null)], [macPairTarget(macRpc, false)]))
    ).toEqual([srvRow(true), macRow])
  })

  it('discovers verified Mac client on app page with masked catalog, preserves local/paused/sibling isolation, and refreshes on reconnect', async () => {
    const devexBot = testBot('bot-devex', 'Brennan devex')
    const pausedBot = testBot('bot-paused', 'Paused', true)
    const siblingBot = testBot('bot-shared', 'Mac Shared')
    const winBot = testBot('bot-win', 'Win Bot')
    let linuxRelays: MobileRelayHost[] = [MAC_OFFLINE_RELAY, WIN_OFFLINE_RELAY]
    let nextRelayListPromise: (() => Promise<MobileRelayHost[]>) | null = null
    const readRelays = async () => {
      const pending = nextRelayListPromise
      nextRelayListPromise = null
      return pending ? pending() : linuxRelays
    }
    const makeLinux = (inst: string) => makeLinuxRelayRpc(inst, devexBot, readRelays)
    const makeMac = (inst: string, serverKey: string, bots = [devexBot, pausedBot, siblingBot]) =>
      makeMacPairRpc(inst, serverKey, bots)

    const linux1 = makeLinux('inst-linux')
    const mac1 = makeMac('inst-mac', PUB_KEY_FINGERPRINT)
    seedMaskedCatalog()

    let allClients: ReturnType<RpcClientContextValue['getAllClients']> = [
      { hostId: 'host-linux', client: linux1.client, pairedPeerFingerprint: PUB_KEY_FINGERPRINT },
      { hostId: 'host-mac', client: mac1.client }
    ]
    const hostStates = connectedStates()
    const { rpcCtx, acquire, allListeners } = makeHookRpcCtx(() => allClients, hostStates)
    const mounted = await mountMentions(rpcCtx, linux1.client)
    const { botScopes } = mounted

    expect(mounted.latest().entries).toHaveLength(1)
    expect(
      mounted.latest().bots.map(({ id, name, paused, client, server, hostOffline }) => ({
        id,
        name,
        paused,
        client,
        server,
        hostOffline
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
      ...mounted.latest().bots[2],
      key: `${hostBotsKey('host-linux')}\0bot-shared`,
      name: 'Linux Shared',
      purpose: 'Talk to devex',
      client: undefined
    }
    const lookup = createScopedBotLookup(
      new Map([['bot-shared', localShared]]),
      mounted.latest().slices
    )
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
    const liveClient = [{ client: 'inst-mac', server: undefined, hostOffline: false }]
    const liveServer = [{ client: undefined, server: 'env-mac', hostOffline: false }]
    const offlineServer = [{ client: undefined, server: 'env-mac', hostOffline: true }]
    const offlineWin = [{ client: undefined, server: 'env-win', hostOffline: true }]
    let releaseCatalog = holdCatalog()
    await runAndFlush(() => allListeners.forEach((fn) => fn()))
    expect(botScopes('bot-devex')).toEqual(liveClient)
    expect(botScopes('bot-win')).toEqual(offlineWin)
    await runAndFlush(releaseCatalog)
    expect(botScopes('bot-devex')).toEqual(liveClient)
    expect(botScopes('bot-win')).toEqual(offlineWin)

    // Disconnecting the client restores the offline-only server fallback without exposing a duplicate.
    hostStates.set('host-mac', 'disconnected')
    releaseCatalog = holdCatalog()
    await runAndFlush(() => allListeners.forEach((fn) => fn()))
    expect(botScopes('bot-devex')).toEqual(offlineServer)
    await runAndFlush(releaseCatalog)
    expect(botScopes('bot-devex')).toEqual(offlineServer)

    // Reconnecting the client restores live client priority.
    hostStates.set('host-mac', 'connected')
    await runAndFlush(() => allListeners.forEach((fn) => fn()))
    expect(botScopes('bot-devex')).toEqual(liveClient)

    // Early callback #1 (while relay feed re-reads after reconnect) keeps live client unique,
    // and server recovery online takes server priority before and after catalog settles.
    let releaseRelayList!: (hosts: MobileRelayHost[]) => void
    nextRelayListPromise = () => new Promise((resolve) => void (releaseRelayList = resolve))
    releaseCatalog = holdCatalog()
    await reconnectRpc(linux1.client)
    expect(relayHostsFeed(linux1.client).getAllSnapshot()).toBeNull()
    expect(botScopes('bot-devex')).toEqual(liveClient)
    expect(botScopes('bot-win')).toEqual(offlineWin)

    linuxRelays = [MAC_ONLINE_RELAY, WIN_OFFLINE_RELAY]
    await runAndFlush(() => releaseRelayList(linuxRelays))
    expect(botScopes('bot-devex')).toEqual(liveServer)
    await runAndFlush(releaseCatalog)
    expect(botScopes('bot-devex')).toEqual(liveServer)
    linuxRelays = [MAC_OFFLINE_RELAY]

    // Reconnect with a different Linux client/fingerprint drops old Mac match, then matches a reconnected Mac client.
    const linux2 = makeLinux('inst-linux')
    const newFp = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
    allClients = [
      { hostId: 'host-linux', client: linux2.client, pairedPeerFingerprint: newFp },
      { hostId: 'host-mac', client: mac1.client }
    ]
    await mounted.update(linux2.client)
    expect(mounted.latest().bots).toEqual([])

    const mac2 = makeMac('inst-mac-2', newFp, [devexBot])
    allClients = [
      { hostId: 'host-linux', client: linux2.client, pairedPeerFingerprint: newFp },
      { hostId: 'host-mac', client: mac2.client }
    ]
    await runAndFlush(() => allListeners.forEach((fn) => fn()))
    expect(mounted.botRows()).toEqual([
      { id: 'bot-devex', client: 'inst-mac-2', server: undefined, hostOffline: false }
    ])
    await mounted.unmount()
  })

  it('restores connected client candidate after partial live-server takeover without resurrecting disconnected clients', async () => {
    const [devexBot, winBot] = [
      testBot('bot-devex', 'Brennan devex'),
      testBot('bot-win', 'Win Bot')
    ]
    let linuxRelays: MobileRelayHost[] = [MAC_OFFLINE_RELAY, WIN_OFFLINE_RELAY]
    let nextRelayListPromise: (() => Promise<MobileRelayHost[]>) | null = null
    const linux = makeLinuxRelayRpc('inst-linux', devexBot, async () => {
      const pending = nextRelayListPromise
      nextRelayListPromise = null
      return pending ? pending() : linuxRelays
    })
    const mac = makeMacPairRpc('inst-mac', PUB_KEY_FINGERPRINT, [devexBot])
    seedMaskedCatalog()
    const hostStates = connectedStates()
    let allClients: ReturnType<RpcClientContextValue['getAllClients']> = [
      { hostId: 'host-linux', client: linux.client, pairedPeerFingerprint: PUB_KEY_FINGERPRINT },
      { hostId: 'host-mac', client: mac.client }
    ]
    const { rpcCtx } = makeHookRpcCtx(() => allClients, hostStates)
    const mounted = await mountMentions(rpcCtx, linux.client)
    const { botScopes } = mounted
    const holdNextRelayList = () => {
      let release!: (hosts: MobileRelayHost[]) => void
      nextRelayListPromise = () => new Promise((resolve) => void (release = resolve))
      return (hosts: MobileRelayHost[]) => release(hosts)
    }
    await act(async () => {
      publishHostBots(
        hostBotsKey('host-linux', 'runtime:env-win'),
        { bots: [winBot], hideBotCreated: false },
        botClientId(linux.client),
        'inst-win',
        'prior'
      )
    })
    const liveClient = [{ client: 'inst-mac', server: undefined, hostOffline: false }]
    const liveServer = [{ client: undefined, server: 'env-mac', hostOffline: false }]
    const offlineServer = [{ client: undefined, server: 'env-mac', hostOffline: true }]
    expect(botScopes('bot-devex')).toEqual(liveClient)

    // 1) Mac server recovers while catalog read stays pending -> live server wins uniquely.
    linuxRelays = [MAC_ONLINE_RELAY, WIN_OFFLINE_RELAY]
    const releaseCatalog1 = holdCatalog()
    await reconnectRpc(linux.client)
    expect(botScopes('bot-devex')).toEqual(liveServer)

    // 2) While catalog read is still pending, Linux disconnects/reconnects with next relay read pending ->
    //    connected inst-mac client immediately wins again without falling back to offline env-mac.
    const releaseRelay2 = holdNextRelayList()
    await reconnectRpc(linux.client)
    expect(relayHostsFeed(linux.client).getAllSnapshot()).toBeNull()
    expect(botScopes('bot-devex')).toEqual(liveClient)
    expect(botScopes('bot-win')).toEqual([
      { client: undefined, server: 'env-win', hostOffline: true }
    ])

    // 3) Settling on live server still preserves the validated client candidate for a later pending reconnect.
    await runAndFlush(() => {
      releaseCatalog1()
      releaseRelay2([MAC_ONLINE_RELAY, WIN_OFFLINE_RELAY])
    })
    expect(botScopes('bot-devex')).toEqual(liveServer)
    const releaseRelay3 = holdNextRelayList()
    await reconnectRpc(linux.client)
    expect(botScopes('bot-devex')).toEqual(liveClient)

    // 4) Disconnecting and removing Mac client before the pending reconnect must NOT resurrect inst-mac
    //    even with reciprocal relay pairing, and must not issue bots reads while the relay list is pending.
    await runAndFlush(() => releaseRelay3([MAC_ONLINE_RELAY, WIN_OFFLINE_RELAY]))
    expect(botScopes('bot-devex')).toEqual(liveServer)
    hostStates.set('host-mac', 'disconnected')
    allClients = [
      { hostId: 'host-linux', client: linux.client, pairedPeerFingerprint: PUB_KEY_FINGERPRINT }
    ]
    const [linuxBefore, macBefore] = [linux.methods.length, mac.methods.length]
    const releaseRelay4 = holdNextRelayList()
    await reconnectRpc(linux.client)
    expect(botScopes('bot-devex')).toEqual(offlineServer)
    expect([
      ...botReadCalls(linux.methods, linuxBefore),
      ...botReadCalls(mac.methods, macBefore)
    ]).toEqual([])
    await runAndFlush(() => releaseRelay4([MAC_OFFLINE_RELAY, WIN_OFFLINE_RELAY]))
    expect(botScopes('bot-devex')).toEqual(offlineServer)
    await mounted.unmount()
  })

  it('defers preserved-client fetches across same-client installation changes until settled reconciliation', async () => {
    const [oldBot, newBot] = [testBot('bot-old', 'Old Mac Bot'), testBot('bot-new', 'New Mac Bot')]
    const linux = makeLinuxRelayRpc('inst-linux', oldBot, async () => [WIN_OFFLINE_RELAY])
    let [macInst, macGen, macBots, macRoster] = [
      'inst-mac-1',
      1,
      [oldBot],
      [{ id: 'bot-old', specialty: 'Old purpose' }]
    ]
    const mac = makeMacPairRpc(
      () => macInst,
      PUB_KEY_FINGERPRINT,
      () => macBots,
      () => macRoster
    )
    mac.client.getGeneration = () => macGen
    seedMaskedCatalog()

    const allClients: ReturnType<RpcClientContextValue['getAllClients']> = [
      { hostId: 'host-linux', client: linux.client, pairedPeerFingerprint: PUB_KEY_FINGERPRINT },
      { hostId: 'host-mac', client: mac.client }
    ]
    const { rpcCtx, allListeners } = makeHookRpcCtx(() => allClients, connectedStates())
    const mounted = await mountMentions(rpcCtx, linux.client)
    expect(mounted.botRows(true)).toEqual([
      {
        id: 'bot-old',
        client: 'inst-mac-1',
        server: undefined,
        hostOffline: false,
        purpose: 'Old purpose'
      }
    ])

    // Same RpcClient reconnects with a new connection epoch and a new installation ID while
    // a partial callback fires before settled reconciliation completes.
    ;[macInst, macGen, macBots, macRoster] = [
      'inst-mac-2',
      2,
      [newBot],
      [{ id: 'bot-new', specialty: 'New purpose' }]
    ]
    const macBefore = mac.methods.length
    const releaseCatalog = holdCatalog()
    await runAndFlush(() => allListeners.forEach((fn) => fn()))

    // Partial pass retains the cached projection without starting a stale-installation fetch.
    expect(mounted.botRows()).toEqual([
      { id: 'bot-old', client: 'inst-mac-1', server: undefined, hostOffline: false }
    ])
    expect(botReadCalls(mac.methods, macBefore)).toEqual([])

    // Settled reconciliation confirms inst-mac-2 and fetches its bots without a second trigger.
    await runAndFlush(releaseCatalog)
    expect(mounted.botRows(true)).toEqual([
      {
        id: 'bot-new',
        client: 'inst-mac-2',
        server: undefined,
        hostOffline: false,
        purpose: 'New purpose'
      }
    ])
    await mounted.unmount()
  })
})
