// A paired machine's WSL host starts, stops or sleeps while this window stays open: the machine
// announces relayHostsChanged, and Settings › Bots must follow it live rather than keep the list it
// read at launch (a host stopped at launch stayed "stopped" for hours, even while it ran).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate } from '@/i18n/i18n'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  readRelayedWslHosts,
  relayedWslHostOf,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AppState } from '@/store/types'
import {
  refreshRelayedWslHosts,
  setRelayedWslHostStatusStore
} from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { computeBotHostListing } from '@/lib/bot-host-listing'
import {
  botSettingsServerDetail,
  relayedWslHostAwaitsWake
} from '@/components/settings/bots/bot-settings-server-detail'
import { useAppStore } from '@/store'
import { emitRuntimeClientWindowEvent } from './runtime-client-window-events'

const MACHINE = 'win-desktop'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:bots1'
})
const HOST = toRuntimeExecutionHostId(RELAYED)
const ready: RelayedWslHostView = {
  environmentId: RELAYED,
  pairedEnvironmentId: MACHINE,
  pairedName: 'Desk PC',
  label: 'bots1',
  distro: 'bots1',
  relay: 'ready'
}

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

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only id, key and pairing.
const machine = {
  id: MACHINE,
  name: 'Desk PC',
  hostKeyFingerprint: 'fp',
  pairingRevision: 1
} as unknown as AppState['runtimeEnvironments'][number]
// This computer's own WSL host: a managed server, never a machine that relays others.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only id, source and deployment.
const localWsl = {
  ...machine,
  id: 'local-wsl',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
} as AppState['runtimeEnvironments'][number]

let machineListing: RelayedWslHostView[]
let statuses: Map<string, RuntimeEnvironmentStatus>

beforeEach(() => {
  useAppStore.setState({ runtimeEnvironments: [machine, localWsl] })
  machineListing = [{ ...ready, relay: 'unavailable', stopped: true }]
  statuses = new Map([[MACHINE, verified(MACHINE, [])]])
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        listRelayedWslHosts: async () => [{ pairedEnvironmentId: MACHINE, hosts: machineListing }],
        // The host's own status, read only while its machine lists it awake.
        call: async () => ({
          ok: true,
          result: { runtimeId: 'bots1-runtime', capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] }
        })
      }
    }
  })
  setRelayedWslHostStatusStore({
    statusIds: () => statuses.keys(),
    answered: (id) => statuses.has(id),
    publish: (id, status) => statuses.set(id, verified(id, status.capabilities ?? [])),
    clear: (id) => statuses.delete(id),
    machineConnected: () => true
  })
})

afterEach(async () => {
  setRelayedWslHostStatusStore(null)
  // The catalog is module state: a shared test worker's next file must start empty.
  machineListing = []
  await refreshRelayedWslHosts()
  vi.unstubAllGlobals()
  setRelayedWslHosts([])
})

/** The machine announced a change; resolves once the re-read it starts has published. */
async function announce(): Promise<void> {
  expect(emitRuntimeClientWindowEvent(MACHINE, { type: 'relayHostsChanged' })).toBe(true)
  await vi.waitFor(() =>
    expect(JSON.stringify(readRelayedWslHosts())).toBe(JSON.stringify(machineListing))
  )
  // The host-status read the new listing starts.
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function botsHost(): { state: string | undefined; detail: string | null; wake: boolean } {
  const listing = computeBotHostListing(
    {
      runtimeEnvironments: [machine],
      runtimeEnvironmentCatalogHydrated: true,
      folderWorkspaces: [],
      runtimeStatusByEnvironmentId: statuses,
      relayedWslHosts: readRelayedWslHosts()
    },
    { state: () => null, updateNeeded: [] },
    { webClient: false }
  )
  const state = listing.hosts.find((host) => host.hostId === HOST)?.state
  const computer = {
    hostId: HOST,
    name: 'bots1 on Desk PC',
    local: false,
    state: state === 'live' ? ('live' as const) : ('offline' as const)
  }
  const relayed = relayedWslHostOf(HOST)
  return {
    state,
    detail: botSettingsServerDetail(computer, translate, relayed, true),
    wake: relayedWslHostAwaitsWake(computer, relayed, true)
  }
}

describe('a relayed WSL host’s list changing while the window stays open', () => {
  it('follows it from stopped at launch, to running, to asleep, in Settings › Bots', async () => {
    await refreshRelayedWslHosts()
    expect(botsHost()).toMatchObject({ state: 'offline', wake: false })
    expect(botsHost().detail).toContain('stopped')

    // Started from its machine: listed live, its bots readable.
    machineListing = [ready]
    await announce()
    expect(botsHost()).toEqual({ state: 'live', detail: null, wake: false })

    // Its machine stopped it idle: asleep, with Wake.
    machineListing = [{ ...ready, relay: 'unavailable', idle: true }]
    await announce()
    expect(botsHost()).toMatchObject({ state: 'offline', wake: true })
    expect(botsHost().detail).toContain('asleep on Desk PC')
  })

  it('updates only the sender while a full list waits for a slow peer', async () => {
    const peers = ['B', 'C'].map((pairedEnvironmentId) => ({
      pairedEnvironmentId,
      hosts: [
        {
          ...ready,
          pairedEnvironmentId,
          environmentId: toRelayedWslHostEnvironmentId({
            pairedEnvironmentId,
            hostEnvironmentId: 'wsl:bots1'
          })
        }
      ]
    }))
    const original = [{ pairedEnvironmentId: MACHINE, hosts: machineListing }, ...peers]
    const slow = Promise.withResolvers<typeof original>()
    const list = vi
      .fn(async (id?: string) =>
        id === MACHINE ? [{ pairedEnvironmentId: MACHINE, hosts: [ready] }] : slow.promise
      )
      .mockResolvedValueOnce(original)
    const call = vi.fn(async () => ({ ok: false }))
    vi.stubGlobal('window', { api: { runtimeEnvironments: { listRelayedWslHosts: list, call } } })
    await refreshRelayedWslHosts()
    const full = refreshRelayedWslHosts()
    list.mockClear()
    call.mockClear()
    emitRuntimeClientWindowEvent(MACHINE, { type: 'relayHostsChanged' })
    const expected = [ready, ...peers.flatMap((peer) => peer.hosts)]
    try {
      await vi.waitFor(() => expect(readRelayedWslHosts()).toEqual(expected))
      expect(list.mock.calls).toEqual([[MACHINE]])
      expect(call.mock.calls).toEqual([[expect.objectContaining({ selector: RELAYED })]])
    } finally {
      list.mockResolvedValue([])
      slow.resolve(original)
      await full
    }
    expect(readRelayedWslHosts()).toEqual(expected)
  })

  it('re-reads only for a machine the user paired, never a relayed or managed host', async () => {
    // Nothing still out from the launch read can answer after the check below.
    await refreshRelayedWslHosts()
    const list = vi.fn(async () => [])
    vi.stubGlobal('window', { api: { runtimeEnvironments: { listRelayedWslHosts: list } } })
    for (const environmentId of [RELAYED, 'local-wsl', 'not-paired']) {
      expect(emitRuntimeClientWindowEvent(environmentId, { type: 'relayHostsChanged' })).toBe(true)
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(list).not.toHaveBeenCalled()
    emitRuntimeClientWindowEvent(MACHINE, { type: 'relayHostsChanged' })
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1))
  })
})
