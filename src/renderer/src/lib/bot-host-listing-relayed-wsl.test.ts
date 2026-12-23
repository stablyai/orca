import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import {
  installSharedBotHostCatalog,
  sharedBotHostsHydrated
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  computeBotHostListing,
  installBotHostListing,
  type BotHostListingInput
} from './bot-host-listing'
import { readBotHostState, setBotHostListing, type BotHostListing } from './bot-catalog-snapshot'
import { listRelayedWslBotHosts } from './bot-host-listing-relayed'

const MACHINE = 'win-desktop'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const HOST = toRuntimeExecutionHostId(RELAYED)
const KEY = `orca.bots.pairedHostList.v2:${HOST}`
const view = (overrides: Partial<RelayedWslHostView> = {}): RelayedWslHostView => ({
  environmentId: RELAYED,
  pairedEnvironmentId: MACHINE,
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  ...overrides
})
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only id, key and pairing.
const machine = {
  id: MACHINE,
  name: 'Windows PC',
  hostKeyFingerprint: 'fp',
  pairingRevision: 1
} as unknown as AppState['runtimeEnvironments'][number]

const verified = (environmentId: string, capabilities: string[]) =>
  runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only capabilities.
    status: { runtimeId: `${environmentId}-runtime`, capabilities } as RuntimeStatus,
    verification: 'verified',
    transport: 'ready'
  })

function statuses(hostCapabilities: string[] | null, machineUp = true): RuntimeStatuses {
  return new Map([
    ...(machineUp ? [[MACHINE, verified(MACHINE, [])] as const] : []),
    ...(hostCapabilities ? [[RELAYED, verified(RELAYED, hostCapabilities)] as const] : [])
  ])
}

function listing(
  host: RelayedWslHostView,
  runtimeStatusByEnvironmentId: RuntimeStatuses,
  known = false,
  runtimeEnvironments: AppState['runtimeEnvironments'] = [machine]
) {
  const input: BotHostListingInput = {
    runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: true,
    folderWorkspaces: [],
    runtimeStatusByEnvironmentId,
    relayedWslHosts: [host]
  }
  const result = computeBotHostListing(
    input,
    { state: (hostId) => (known && hostId === HOST ? 'live' : null), updateNeeded: [] },
    { webClient: false }
  )
  return {
    state: result.hosts.find((entry) => entry.hostId === HOST)?.state ?? null,
    updateNeeded: result.updateNeeded.includes(HOST)
  }
}

describe('bots on a paired machine’s own WSL host', () => {
  it('lists the host live while its machine relays to it and it serves bots', () => {
    expect(listing(view(), statuses([BOTS_MOBILE_RUNTIME_CAPABILITY]))).toEqual({
      state: 'live',
      updateNeeded: false
    })
  })

  it('never reads a stopped or unrelayable host, even one whose last status served bots', () => {
    const stale = statuses([BOTS_MOBILE_RUNTIME_CAPABILITY])
    expect(listing(view({ stopped: true }), stale, true).state).toBe('offline')
    expect(listing(view({ relay: 'unavailable' }), stale, true).state).toBe('offline')
    // Idle-stopped: a bot read would wake it, booting the distro with no one asking (E9).
    expect(listing(view({ idle: true }), stale, true).state).toBe('offline')
    expect(listing(view(), statuses([BOTS_MOBILE_RUNTIME_CAPABILITY], false), true).state).toBe(
      'offline'
    )
  })

  it('lists a host asleep or stopped on its machine even if never seen, so Settings can say why', () => {
    // As the machine lists a host it stopped idle: nothing answers there until it wakes.
    const asleep = view({ idle: true, relay: 'unavailable' })
    expect(listing(asleep, statuses(null), false).state).toBe('offline')
    expect(listing(view({ stopped: true }), statuses(null), false).state).toBe('offline')
    // Merely unrelayable, never seen: nothing to say about it yet.
    expect(listing(view({ relay: 'unavailable' }), statuses(null), false).state).toBeNull()
  })

  it('asks for an update when the host’s Orca can’t list bots or can’t be relayed to', () => {
    expect(listing(view(), statuses([]))).toEqual({ state: null, updateNeeded: true })
    expect(listing(view({ needsUpdate: true }), statuses(null))).toEqual({
      state: null,
      updateNeeded: true
    })
    expect(listing(view({ relay: 'update-needed' }), statuses(null))).toEqual({
      state: null,
      updateNeeded: true
    })
  })

  it('drops an in-memory relayed host once its machine is unpaired, even while cached', () => {
    expect(listing(view(), statuses([BOTS_MOBILE_RUNTIME_CAPABILITY]), true, [])).toEqual({
      state: null,
      updateNeeded: false
    })
  })
})

describe('a WSL host’s kept bots across restarts', () => {
  const saved = new Map<string, string>()
  const stops: (() => void)[] = []

  beforeEach(() => {
    saved.clear()
    vi.stubGlobal('localStorage', {
      get length() {
        return saved.size
      },
      key: (index: number) => [...saved.keys()][index] ?? null,
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key)
    })
    vi.stubGlobal('window', {
      addEventListener: () => {},
      dispatchEvent: () => true,
      api: {
        sharedBotHosts: {
          list: async () => ({ hosts: [], sharing: false }),
          onChanged: () => () => {}
        }
      }
    })
    saved.set(KEY, JSON.stringify({ bots: [], threadReplies: false, connectorNeedsSignIn: false }))
    setRelayedWslHosts([])
  })

  afterEach(() => {
    stops.splice(0).forEach((stop) => stop())
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    vi.unstubAllGlobals()
  })

  function startListing(
    webClient: boolean,
    runtimeEnvironments: AppState['runtimeEnvironments'] = [machine]
  ) {
    const store = createStore<BotHostListingInput>(() => ({
      runtimeEnvironments,
      runtimeEnvironmentCatalogHydrated: false,
      folderWorkspaces: [],
      runtimeStatusByEnvironmentId: new Map()
    }))
    stops.push(installBotHostListing(store, webClient))
    return store
  }

  const install = async (runtimeEnvironments: AppState['runtimeEnvironments']) => {
    stops.push(installSharedBotHostCatalog())
    await vi.waitFor(() => expect(sharedBotHostsHydrated()).toBe(true))
    startListing(false, runtimeEnvironments).setState({ runtimeEnvironmentCatalogHydrated: true })
  }

  it('skips storage enumeration on paired web across runtime status updates', () => {
    const key = vi.spyOn(localStorage, 'key')
    const store = startListing(true)
    store.setState({ runtimeEnvironmentCatalogHydrated: true })
    store.setState({ runtimeStatusByEnvironmentId: statuses(null) })
    store.setState({ runtimeStatusByEnvironmentId: statuses(null, false) })
    expect(key).not.toHaveBeenCalled()
  })

  it('waits for both catalogs before restoring a paired machine’s offline host', async () => {
    const key = vi.spyOn(localStorage, 'key')
    stops.push(installSharedBotHostCatalog())
    const store = startListing(false)
    await vi.waitFor(() => expect(sharedBotHostsHydrated()).toBe(true))
    expect(key).not.toHaveBeenCalled()
    store.setState({ runtimeEnvironmentCatalogHydrated: true })
    expect(key).toHaveBeenCalled()
    expect(saved.has(KEY)).toBe(true)
    expect(readBotHostState(HOST)).toBe('offline')
  })

  it('forgets them and drops the host once unpaired, removed by its machine, or re-paired', async () => {
    const emptyKept = JSON.stringify({
      bots: [],
      threadReplies: false,
      connectorNeedsSignIn: false
    })
    const expectDropped = () => {
      expect(saved.has(KEY)).toBe(false)
      expect(readBotHostState(HOST)).toBeNull()
    }
    setRelayedWslHosts([view()])
    await install([machine])
    expect(readBotHostState(HOST)).toBe('offline')
    await install([{ ...machine, pairingRevision: 2 }])
    expectDropped()
    for (const [envs, answered] of [
      [[machine], [MACHINE]],
      [[], undefined]
    ] as const) {
      saved.set(KEY, emptyKept)
      setRelayedWslHosts([], answered)
      await install([...envs])
      expectDropped()
    }
  })
})

describe('a relayed WSL host this client also pairs directly', () => {
  const INSTALLATION = '11111111-2222-4333-8444-555555555555'
  const DIRECT = 'env-wsl-direct'
  const withIdentity = (
    environmentId: string,
    installationId: string,
    transport: 'ready' | 'disconnected' = 'ready'
  ) =>
    runtimeEnvironmentStatusFromSnapshot({
      environmentId,
      pairingRevision: 0,
      sequence: 1,
      checkedAt: 1,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only these fields.
      status: {
        runtimeId: 'rt-wsl',
        capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY],
        hostDescriptor: { installationId }
      } as RuntimeStatus,
      verification: 'verified',
      transport
    })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only id, key and pairing.
  const direct = {
    id: DIRECT,
    name: 'Ubuntu (direct)',
    hostKeyFingerprint: 'fp2',
    pairingRevision: 1
  } as unknown as AppState['runtimeEnvironments'][number]

  it('lists its agents once, under the direct pairing', () => {
    const both = new Map([
      ...statuses([BOTS_MOBILE_RUNTIME_CAPABILITY]),
      [DIRECT, withIdentity(DIRECT, INSTALLATION)]
    ])
    const relayed = view({ installationId: INSTALLATION, runtimeId: 'rt-wsl' })
    expect(listing(relayed, both, false, [machine, direct]).state).toBeNull()
    const result = computeBotHostListing(
      {
        runtimeEnvironments: [machine, direct],
        runtimeEnvironmentCatalogHydrated: true,
        folderWorkspaces: [],
        runtimeStatusByEnvironmentId: both,
        relayedWslHosts: [relayed]
      },
      { state: () => null, updateNeeded: [] },
      { webClient: false }
    )
    const listed = result.hosts.map((entry) => entry.hostId)
    expect(listed).toContain(toRuntimeExecutionHostId(DIRECT))
    expect(listed).not.toContain(HOST)
  })

  it('keeps an idle relayed host listed, for its Wake, while the direct link is live', () => {
    const both = new Map([...statuses(null), [DIRECT, withIdentity(DIRECT, INSTALLATION)]])
    const asleep = view({ installationId: INSTALLATION, runtimeId: 'rt-wsl', idle: true })
    expect(listing(asleep, both, false, [machine, direct]).state).toBe('offline')
  })

  it('never restores a folded host’s kept bots as an offline row of its own', () => {
    const both = new Map([
      ...statuses([BOTS_MOBILE_RUNTIME_CAPABILITY]),
      [DIRECT, withIdentity(DIRECT, INSTALLATION)]
    ])
    const hosts: BotHostListing['hosts'][number][] = []
    listRelayedWslBotHosts(
      {
        runtimeEnvironmentCatalogHydrated: true,
        runtimeEnvironments: [machine, direct],
        runtimeStatusByEnvironmentId: both,
        relayedWslHosts: [view({ installationId: INSTALLATION, runtimeId: 'rt-wsl' })]
      },
      new Set([MACHINE, DIRECT]),
      { state: () => 'live', keptHostIds: [HOST] },
      hosts,
      []
    )
    expect(hosts.map((entry) => entry.hostId)).not.toContain(HOST)
  })

  it('lists the relayed host’s agents live while only the relay reaches it', () => {
    // The direct pairing's last verified status is kept across restarts; its link is down.
    const both = new Map([
      ...statuses([BOTS_MOBILE_RUNTIME_CAPABILITY]),
      [DIRECT, withIdentity(DIRECT, INSTALLATION, 'disconnected')]
    ])
    const relayed = view({ installationId: INSTALLATION, runtimeId: 'rt-wsl' })
    expect(listing(relayed, both, false, [machine, direct]).state).toBe('live')
  })

  it('still lists the relayed host when the direct pairing is another server', () => {
    const both = new Map([
      ...statuses([BOTS_MOBILE_RUNTIME_CAPABILITY]),
      [DIRECT, withIdentity(DIRECT, '22222222-2222-4333-8444-555555555555')]
    ])
    const relayed = view({ installationId: INSTALLATION, runtimeId: 'rt-wsl' })
    expect(listing(relayed, both, false, [machine, direct]).state).toBe('live')
  })
})
