// E9 on reconnect: a host stops idle while this window is away from its machine. When the machine
// answers a fresh list saying so, no pass, not even a transient one, may stream the host with the
// list from before the outage: a stream queues a project refresh whose untagged read wakes it.
import { afterEach, expect, it } from 'vitest'
import {
  noteRelayedWslMachinesListed,
  relayedWslContactEpoch,
  relayedWslHostsSnapshot,
  setRelayedWslHosts,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { RelayedWslHostCatalog } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { watchRelayedWslMachineContact } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-contact-watch'
import { getRuntimeClientEventEnvironmentIds } from './runtime-environment-subscription-selection'

const MACHINE = 'win-desktop'
const HOST_ID = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const awake: RelayedWslHostView = {
  environmentId: HOST_ID,
  pairedEnvironmentId: MACHINE,
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}
// How a machine lists a host it stopped idle: nothing answers there until it wakes.
const idled: RelayedWslHostView = { ...awake, relay: 'unavailable', idle: true }

const machineStatuses = (): RuntimeStatuses =>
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
        verification: 'verified',
        transport: 'ready'
      })
    ]
  ])

const streamed = (): string[] =>
  getRuntimeClientEventEnvironmentIds({
    runtimeEnvironments: [],
    settings: null,
    sshStateByEnvironment: new Map(),
    runtimeStatusByEnvironmentId: machineStatuses(),
    relayedWslHosts: relayedWslHostsSnapshot()
  })

afterEach(() => {
  noteRelayedWslMachinesListed([MACHINE], relayedWslContactEpoch())
  setRelayedWslHosts([])
})

it('never streams a host that idled during the outage, in any pass of the fresh list', async () => {
  const catalog = new RelayedWslHostCatalog(
    async () => [{ pairedEnvironmentId: MACHINE, hosts: answer }],
    (views, answered, listed) => setRelayedWslHosts(views, answered, listed)
  )
  let answer: RelayedWslHostView[] = [awake]
  await catalog.refresh()
  expect(streamed()).toContain(HOST_ID)

  let connected = true
  let notify = () => {}
  const stop = watchRelayedWslMachineContact({
    machineConnected: () => connected,
    subscribe: (listener) => {
      notify = listener
      return () => {}
    },
    relist: () => {}
  })
  connected = false
  notify()
  connected = true
  notify()

  // Every pass a listener sees while the machine's fresh list lands.
  const passes: string[][] = []
  const unsubscribe = subscribeRelayedWslHosts(() => passes.push(streamed()))
  answer = [idled]
  await catalog.refresh()
  unsubscribe()
  stop()

  expect(passes.length).toBeGreaterThan(0)
  expect(passes.flat()).not.toContain(HOST_ID)
  expect(streamed()).not.toContain(HOST_ID)
})
