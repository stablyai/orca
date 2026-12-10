import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  relayedWslHostsSnapshot,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  createRuntimeEnvironmentStoreSyncSubscriber,
  getRuntimeClientEventEnvironmentIds,
  type RuntimeEnvironmentStoreSyncState
} from './runtime-environment-subscription-selection'
import { createRuntimeClientEventsSync } from './runtime-client-events-sync'
import { syncStreamsOnRelayedWslHostLists } from './relayed-wsl-host-client-events'

const MACHINE = 'win-desktop'
const HOST_ID = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:Ubuntu'
})

function view(overrides: Partial<RelayedWslHostView> = {}): RelayedWslHostView {
  return {
    environmentId: HOST_ID,
    pairedEnvironmentId: MACHINE,
    pairedName: 'Windows PC',
    label: 'Ubuntu',
    distro: 'Ubuntu',
    relay: 'ready',
    ...overrides
  }
}

function machineStatuses(reachable = true): RuntimeStatuses {
  return new Map([
    [
      MACHINE,
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: MACHINE,
        pairingRevision: 0,
        sequence: 1,
        checkedAt: 1,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selection reads only contact.
        status: { runtimeId: 'machine-runtime' } as RuntimeStatus,
        verification: reachable ? 'verified' : 'unavailable',
        transport: reachable ? 'ready' : 'disconnected'
      })
    ]
  ])
}

function syncState(statuses = machineStatuses()): RuntimeEnvironmentStoreSyncState {
  return {
    runtimeEnvironments: [],
    settings: null,
    sshStateByEnvironment: new Map(),
    runtimeStatusByEnvironmentId: statuses,
    relayedWslHosts: relayedWslHostsSnapshot()
  }
}

afterEach(() => setRelayedWslHosts([]))

describe('client events from a paired machine’s own WSL host', () => {
  it('streams a host its machine lists as reachable, while the machine is in contact', () => {
    setRelayedWslHosts([view()])
    expect(getRuntimeClientEventEnvironmentIds(syncState())).toEqual([HOST_ID])
  })

  it.each([
    ['stopped', view({ stopped: true })],
    ['not relayable', view({ relay: 'unavailable' })],
    ['too old to relay to', view({ needsUpdate: true })]
  ])('never opens a stream to a host that is %s', (_label, host) => {
    setRelayedWslHosts([host])
    expect(getRuntimeClientEventEnvironmentIds(syncState())).toEqual([])
  })

  it('opens no stream while the machine it runs on is out of contact', () => {
    setRelayedWslHosts([view()])
    expect(getRuntimeClientEventEnvironmentIds(syncState(machineStatuses(false)))).toEqual([])
  })

  it('subscribes when a new list shows the host, and unsubscribes when one shows it stopped', async () => {
    const unsubscribe = vi.fn()
    const subscribe = vi.fn(async (_environmentId: string) => ({ unsubscribe }))
    const statuses = machineStatuses()
    const read = (): RuntimeEnvironmentStoreSyncState => syncState(statuses)
    const sync = createRuntimeClientEventsSync({
      getDesiredEnvironmentIds: () => getRuntimeClientEventEnvironmentIds(read()),
      subscribe,
      onEvent: () => {}
    })
    const handle = createRuntimeEnvironmentStoreSyncSubscriber({
      initialDesiredEnvironmentIds: [],
      initialReachableEnvironmentIds: [],
      buildEnvironmentKey: (ids) => [...ids].sort().join('\n'),
      getDesiredEnvironmentIds: getRuntimeClientEventEnvironmentIds,
      getReachableEnvironmentIds: () => [],
      requestProjectRefresh: () => {},
      markEnvironmentSshStateStale: () => {},
      sync: sync.sync
    })
    const stop = syncStreamsOnRelayedWslHostLists(read, handle)

    setRelayedWslHosts([view()])
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1))
    expect(subscribe.mock.calls[0]?.[0]).toBe(HOST_ID)

    setRelayedWslHosts([view({ stopped: true })])
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1))
    expect(subscribe).toHaveBeenCalledTimes(1)

    stop()
    sync.stop()
  })
})
