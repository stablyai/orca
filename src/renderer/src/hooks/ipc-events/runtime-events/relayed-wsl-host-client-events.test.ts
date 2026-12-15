import { afterEach, describe, expect, it } from 'vitest'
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
  getRuntimeClientEventEnvironmentIds,
  type RuntimeEnvironmentStoreSyncState
} from './runtime-environment-subscription-selection'

const MACHINE = 'win-desktop'
const HOST_ID = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:Ubuntu'
})

const view = (overrides: Partial<RelayedWslHostView> = {}): RelayedWslHostView => ({
  environmentId: HOST_ID,
  pairedEnvironmentId: MACHINE,
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  ...overrides
})

const machineStatuses = (reachable = true): RuntimeStatuses =>
  new Map([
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

const syncState = (statuses = machineStatuses()): RuntimeEnvironmentStoreSyncState => ({
  runtimeEnvironments: [],
  settings: null,
  sshStateByEnvironment: new Map(),
  runtimeStatusByEnvironmentId: statuses,
  relayedWslHosts: relayedWslHostsSnapshot()
})

afterEach(() => setRelayedWslHosts([]))

describe('client events from a paired machine’s own WSL host', () => {
  it('streams a host its machine lists as reachable, while the machine is in contact', () => {
    setRelayedWslHosts([view()])
    expect(getRuntimeClientEventEnvironmentIds(syncState())).toEqual([HOST_ID])
  })

  it.each([
    ['stopped', view({ stopped: true })],
    ['not relayable', view({ relay: 'unavailable' })],
    ['too old to relay to', view({ needsUpdate: true })],
    // Its machine would wake it for the stream, booting the distro with no one asking (E9).
    ['stopped idle by its machine', view({ idle: true })]
  ])('never opens a stream to a host that is %s', (_label, host) => {
    setRelayedWslHosts([host])
    expect(getRuntimeClientEventEnvironmentIds(syncState())).toEqual([])
  })

  it('opens no stream while the machine it runs on is out of contact', () => {
    setRelayedWslHosts([view()])
    expect(getRuntimeClientEventEnvironmentIds(syncState(machineStatuses(false)))).toEqual([])
  })
})
