import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { Bot } from '../../../shared/bot-types'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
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
import { publishBots, readBotHostState, readBots, setBotHostListing } from './bot-catalog-snapshot'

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

const verified = (
  environmentId: string,
  capabilities: string[],
  runtimeId = `${environmentId}-runtime`
) =>
  runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only status facts.
    status: { runtimeId, capabilities } as RuntimeStatus,
    verification: 'verified',
    transport: 'ready'
  })

const unreachable = (environmentId: string, runtimeId: string) =>
  runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only status facts.
    status: { runtimeId } as RuntimeStatus,
    verification: 'unavailable',
    transport: 'disconnected'
  })

const connecting = (environmentId: string, runtimeId: string) =>
  runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only status facts.
    status: { runtimeId } as RuntimeStatus,
    verification: 'checking',
    transport: 'connecting'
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

describe('a WSL host this client also pairs directly', () => {
  const DIRECT = 'wsl-orcad'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only id, key and pairing.
  const direct = {
    id: DIRECT,
    name: 'Ubuntu',
    hostKeyFingerprint: 'fp-wsl',
    pairingRevision: 1
  } as unknown as AppState['runtimeEnvironments'][number]

  const paired = (
    relayedRuntimeId: string,
    directRuntimeId: string | null = relayedRuntimeId
  ): RuntimeStatuses =>
    new Map([
      [MACHINE, verified(MACHINE, [])],
      [RELAYED, verified(RELAYED, [BOTS_MOBILE_RUNTIME_CAPABILITY], relayedRuntimeId)],
      ...(directRuntimeId
        ? [[DIRECT, verified(DIRECT, [BOTS_MOBILE_RUNTIME_CAPABILITY], directRuntimeId)] as const]
        : [])
    ])

  const directEnvironment = (runtimeId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only id, key and pairing.
    ({
      ...direct,
      runtimeId
    }) as unknown as AppState['runtimeEnvironments'][number]

  const computedListing = (
    runtimeStatusByEnvironmentId: RuntimeStatuses,
    runtimeEnvironments: AppState['runtimeEnvironments'] = [machine, direct]
  ) =>
    computeBotHostListing(
      {
        runtimeEnvironments,
        runtimeEnvironmentCatalogHydrated: true,
        folderWorkspaces: [],
        runtimeStatusByEnvironmentId,
        relayedWslHosts: [view()]
      },
      { state: () => null, updateNeeded: [] },
      { webClient: false }
    )

  const listedStates = (
    runtimeStatusByEnvironmentId: RuntimeStatuses,
    runtimeEnvironments?: AppState['runtimeEnvironments']
  ) =>
    new Map(
      computedListing(runtimeStatusByEnvironmentId, runtimeEnvironments).hosts.map((host) => [
        host.hostId,
        host.state
      ])
    )

  const serverBot = (hostId: ExecutionHostId): Bot => ({
    id: 'same-server-bot',
    name: 'Release Helper',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog stamps a runtime host on remote bots.
    hostId: hostId as Bot['hostId'],
    folder: 'release-helper',
    folderWorkspaceId: 'release-helper-home',
    chatSessionId: 'session-same-server',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  })

  it('lists the host once, through the direct pairing rather than the relay too', () => {
    const states = listedStates(paired('wsl-runtime'))
    expect(states.get(toRuntimeExecutionHostId(DIRECT))).toBe('live')
    expect(states.has(HOST)).toBe(false)
  })

  it('reads the server’s bots once, from the one host that lists them', () => {
    const result = computedListing(paired('wsl-runtime'))
    setBotHostListing(result)
    try {
      const sameServerHosts = result.hosts.filter(
        (host) => host.state === 'live' && host.hostId !== LOCAL_EXECUTION_HOST_ID
      )
      expect(sameServerHosts.map((host) => host.hostId)).toEqual([toRuntimeExecutionHostId(DIRECT)])
      for (const host of sameServerHosts) {
        publishBots([serverBot(host.hostId)], undefined, host.hostId)
      }
      expect(readBots().filter((bot) => bot.id === 'same-server-bot')).toHaveLength(1)
    } finally {
      setBotHostListing({
        hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
        updateNeeded: []
      })
    }
  })

  it('keeps the relayed copy while the direct pairing is not up', () => {
    expect(listedStates(paired('wsl-runtime', null)).get(HOST)).toBe('live')
  })

  it('keeps the relayed copy while the direct pairing is configured but unreachable', () => {
    for (const directStatus of [
      unreachable(DIRECT, 'wsl-runtime'),
      connecting(DIRECT, 'wsl-runtime')
    ]) {
      const states = listedStates(
        new Map([
          [MACHINE, verified(MACHINE, [])],
          [RELAYED, verified(RELAYED, [BOTS_MOBILE_RUNTIME_CAPABILITY], 'wsl-runtime')],
          [DIRECT, directStatus]
        ]),
        [machine, directEnvironment('wsl-runtime')]
      )
      expect(states.get(HOST)).toBe('live')
    }
  })

  it('keeps a relayed host beside a direct pairing that names another runtime', () => {
    expect(listedStates(paired('wsl-runtime', 'other-runtime')).get(HOST)).toBe('live')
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
