// Wires relayed WSL host statuses into the app store from the entry point, so the store never
// imports what its own catalog loads reach.
import { useAppStore } from '@/store/index'
import { recordChangeReaches } from '@/store/record-transitions/keyed-record-change-reads'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { relayedWslHostsSnapshot } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  refreshRelayedWslHostsFresh,
  setRelayedWslHostStatusStore
} from './relayed-wsl-host-catalog'
import { watchRelayedWslMachineContact } from './relayed-wsl-host-contact-watch'
import {
  publishProbedRelayedWslHostStatuses,
  relayedWslHostStatusStoreOf
} from './relayed-wsl-host-statuses'

export function installRelayedWslHostStatuses(): () => void {
  const store = relayedWslHostStatusStoreOf(useAppStore.getState)
  setRelayedWslHostStatusStore(store)
  const stopProbes = publishProbedRelayedWslHostStatuses(store)
  const stopContact = watchRelayedWslMachineContact({
    machineConnected: store.machineConnected,
    subscribe: (listener) => {
      let listAtLastLook = relayedWslHostsSnapshot()
      return useAppStore.subscribe((state, previous) => {
        const statuses = state.runtimeStatusByEnvironmentId
        // Contact is its machine's entry, never a relayed host's own: a host's status answer
        // changes no machine's contact, so only one arriving after the list changed needs a look.
        if (
          statuses !== previous.runtimeStatusByEnvironmentId &&
          (listAtLastLook !== relayedWslHostsSnapshot() ||
            recordChangeReaches(
              statuses,
              previous.runtimeStatusByEnvironmentId,
              (environmentId) => !parseRelayedWslHostEnvironmentId(environmentId)
            ))
        ) {
          listener()
          listAtLastLook = relayedWslHostsSnapshot()
        }
      })
    },
    relist: (machineId) => void refreshRelayedWslHostsFresh(machineId)
  })
  // Its machine's relayed-host socket is ready again: a read on it holds the machine's change
  // watch there, and shows what changed while it was down.
  // Absent where no preload bridge runs (a test window).
  const stopStale = window.api?.runtimeEnvironments?.onRelayedWslHostListStale?.(
    (machineId) => void refreshRelayedWslHostsFresh(machineId)
  )
  return () => {
    stopStale?.()
    stopContact()
    stopProbes()
    setRelayedWslHostStatusStore(null)
  }
}
