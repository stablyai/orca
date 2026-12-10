import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { readBotHostState, setBotHostListing } from './bot-catalog-snapshot'

const MACHINE = 'win-desktop'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const HOST = toRuntimeExecutionHostId(RELAYED)
const KEY = `orca.bots.pairedHostList.v2:${HOST}`

function view(overrides: Partial<RelayedWslHostView> = {}): RelayedWslHostView {
  return {
    environmentId: RELAYED,
    pairedEnvironmentId: MACHINE,
    pairedName: 'Windows PC',
    label: 'Ubuntu',
    distro: 'Ubuntu',
    relay: 'ready',
    ...overrides
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only id, key and pairing.
const machine = {
  id: MACHINE,
  name: 'Windows PC',
  hostKeyFingerprint: 'fp',
  pairingRevision: 1
} as unknown as AppState['runtimeEnvironments'][number]

function verified(environmentId: string, capabilities: string[]) {
  return runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only capabilities.
    status: { runtimeId: `${environmentId}-runtime`, capabilities } as RuntimeStatus,
    verification: 'verified',
    transport: 'ready'
  })
}

function statuses(hostCapabilities: string[] | null, machineUp = true): RuntimeStatuses {
  const entries = new Map<string, ReturnType<typeof verified>>()
  if (machineUp) {
    entries.set(MACHINE, verified(MACHINE, []))
  }
  if (hostCapabilities) {
    entries.set(RELAYED, verified(RELAYED, hostCapabilities))
  }
  return entries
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

  it('never reads a stopped host, even one whose last status served bots', () => {
    const stale = statuses([BOTS_MOBILE_RUNTIME_CAPABILITY])
    expect(listing(view({ stopped: true }), stale, true).state).toBe('offline')
    expect(listing(view({ stopped: true }), stale, false).state).toBeNull()
    expect(listing(view({ relay: 'unavailable' }), stale, true).state).toBe('offline')
  })

  it('dims the host while the machine it runs on is out of contact', () => {
    expect(listing(view(), statuses([BOTS_MOBILE_RUNTIME_CAPABILITY], false), true).state).toBe(
      'offline'
    )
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
    // Before its machine lists it again this session.
    setRelayedWslHosts([])
  })

  afterEach(() => {
    stops.splice(0).forEach((stop) => stop())
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    vi.unstubAllGlobals()
  })

  // Kept lists are pruned only once main has said which agents are shared with this account.
  const install = async (runtimeEnvironments: AppState['runtimeEnvironments']) => {
    stops.push(installSharedBotHostCatalog())
    await vi.waitFor(() => expect(sharedBotHostsHydrated()).toBe(true))
    stops.push(
      installBotHostListing(
        {
          getState: () => ({
            runtimeEnvironments,
            runtimeEnvironmentCatalogHydrated: true,
            folderWorkspaces: [],
            runtimeStatusByEnvironmentId: new Map()
          }),
          subscribe: () => () => {}
        },
        false
      )
    )
  }

  it('keeps them and lists the host offline while its machine stays paired and away', async () => {
    await install([machine])
    expect(saved.has(KEY)).toBe(true)
    expect(readBotHostState(HOST)).toBe('offline')
  })

  it('forgets them and drops the host once that machine is unpaired', async () => {
    await install([])
    expect(saved.has(KEY)).toBe(false)
    expect(readBotHostState(HOST)).toBeNull()
  })

  it('forgets them once its machine answers without that WSL host', async () => {
    setRelayedWslHosts([], [MACHINE])
    await install([machine])
    expect(saved.has(KEY)).toBe(false)
    expect(readBotHostState(HOST)).toBeNull()
  })
})
