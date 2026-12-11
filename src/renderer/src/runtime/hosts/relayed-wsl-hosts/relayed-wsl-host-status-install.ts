// Wires relayed WSL host statuses into the app store from the entry point, so the store never
// imports what its own catalog loads reach.
import { useAppStore } from '@/store/index'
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
    subscribe: (listener) =>
      useAppStore.subscribe((state, previous) => {
        if (state.runtimeStatusByEnvironmentId !== previous.runtimeStatusByEnvironmentId) {
          listener()
        }
      }),
    relist: () => void refreshRelayedWslHostsFresh()
  })
  return () => {
    stopContact()
    stopProbes()
    setRelayedWslHostStatusStore(null)
  }
}
