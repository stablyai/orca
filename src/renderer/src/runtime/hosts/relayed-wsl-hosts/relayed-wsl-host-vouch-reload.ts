// A paired machine verifies after the first all-host load at startup; once it vouches for the
// relay (or a machine newly does), its WSL hosts are listed and every catalog loads again.
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { useAppStore } from '@/store/index'
import {
  runtimeStatusSubscriptionsFor,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { RelayVouchWatch } from './relayed-wsl-host-catalog'

/** The paired machines whose verified status advertises relaying this client. */
export function relayVouchingMachines(statuses: RuntimeStatuses): ReadonlySet<string> {
  const vouching = new Set<string>()
  for (const [environmentId, entry] of statuses) {
    const snapshot = entry.snapshot
    if (
      snapshot?.verification === 'verified' &&
      !snapshot.retired &&
      snapshot.status?.capabilities?.includes(RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY)
    ) {
      vouching.add(environmentId)
    }
  }
  return vouching
}

let stop: (() => void) | null = null

/** Installed once by the window that lists every host's catalogs. */
export function watchRelayVouchingMachines(reloadCatalogs: () => void): () => void {
  stop?.()
  const statuses = runtimeStatusSubscriptionsFor(useAppStore)
  const watch = new RelayVouchWatch()
  watch.gained(relayVouchingMachines(statuses.readStatuses()))
  const stopStatuses = statuses.subscribeStatusChanges(() => {
    if (watch.gained(relayVouchingMachines(statuses.readStatuses()))) {
      reloadCatalogs()
    }
  })
  stop = stopStatuses
  return () => {
    stopStatuses()
    if (stop === stopStatuses) {
      stop = null
    }
  }
}
