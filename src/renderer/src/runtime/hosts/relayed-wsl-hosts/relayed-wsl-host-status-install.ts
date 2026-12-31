// Wires relayed WSL host statuses into the app store from the entry point, so the store never
// imports what its own catalog loads reach.
import { useAppStore } from '@/store/index'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { isRuntimeHostContactRevoked } from '#shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { relayedWslHostsSnapshot } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  forgetRelayedWslMachines,
  refreshRelayedWslHostsFresh,
  setRelayedWslHostStatusStore
} from './relayed-wsl-host-catalog'
import { isWatchingRelayVouches, vouchesForRelay } from './relayed-wsl-host-vouch-reload'
import { canRelayWslHosts, watchRelayedWslMachineContact } from './relayed-wsl-host-contact-watch'
import {
  publishProbedRelayedWslHostStatuses,
  relayedWslHostStatusStoreOf
} from './relayed-wsl-host-statuses'

export function installRelayedWslHostStatuses(): () => void {
  const store = relayedWslHostStatusStoreOf(useAppStore.getState)
  setRelayedWslHostStatusStore(store)
  const stopProbes = publishProbedRelayedWslHostStatuses(store)
  // A degraded startup can finish without installing the catalog reload watcher.
  const withdrawnWithoutWatcher = new Set<string>()
  const stopContact = watchRelayedWslMachineContact({
    machineConnected: store.machineConnected,
    subscribe: (listener) => {
      let listAtLastLook = relayedWslHostsSnapshot()
      return useAppStore.subscribe((state, previous) => {
        const statuses = state.runtimeStatusByEnvironmentId
        const prior = previous.runtimeStatusByEnvironmentId
        const changes = readRecordChanges(statuses, prior)
        if (!changes) {
          return
        }
        let checkContact =
          changes.kind === 'full-resync' || listAtLastLook !== relayedWslHostsSnapshot()
        for (const id of changes.kind === 'addressed' ? changes.keys : statuses.keys()) {
          if (parseRelayedWslHostEnvironmentId(id)) {
            continue
          }
          checkContact = true
          // A refusal or retirement must also withdraw a first list still in flight.
          if (
            isRuntimeHostContactRevoked(statuses.get(id)) &&
            !isRuntimeHostContactRevoked(prior.get(id)) &&
            canRelayWslHosts(state, id, prior.get(id))
          ) {
            if (!isWatchingRelayVouches()) {
              withdrawnWithoutWatcher.add(id)
            }
            forgetRelayedWslMachines([id], 'revoked')
          } else if (
            withdrawnWithoutWatcher.has(id) &&
            vouchesForRelay(statuses.get(id)?.snapshot)
          ) {
            withdrawnWithoutWatcher.delete(id)
            if (!isWatchingRelayVouches()) {
              void refreshRelayedWslHostsFresh(id)
            }
          }
        }
        if (checkContact) {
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
  // A removed paired machine takes its WSL hosts with it: no section of theirs waits on it.
  const stopRemovals = useAppStore.subscribe((state, previous) => {
    if (state.runtimeEnvironments === previous.runtimeEnvironments) {
      return
    }
    const paired = new Set(state.runtimeEnvironments.map((environment) => environment.id))
    const removed = previous.runtimeEnvironments
      .map((environment) => environment.id)
      .filter((id) => !paired.has(id))
    if (removed.length > 0) {
      for (const id of removed) {
        withdrawnWithoutWatcher.delete(id)
      }
      forgetRelayedWslMachines(removed)
    }
  })
  return () => {
    stopRemovals()
    stopStale?.()
    stopContact()
    stopProbes()
    setRelayedWslHostStatusStore(null)
  }
}
