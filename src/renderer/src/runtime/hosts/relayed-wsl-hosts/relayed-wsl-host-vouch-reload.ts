// A paired machine verifies after the first all-host load at startup; once it vouches for the
// relay (or a machine newly does), its WSL hosts are listed and every catalog loads again.
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store/index'
import {
  runtimeStatusSubscriptionsFor,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { relistRecoveredWslMachine } from './relayed-wsl-host-catalog'
import { canRelayWslHosts } from './relayed-wsl-host-contact-watch'

export function vouchesForRelay(snapshot?: RuntimeHostStatusSnapshot): boolean {
  return (
    snapshot?.verification === 'verified' &&
    !snapshot.retired &&
    snapshot.status?.capabilities?.includes(RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY) === true
  )
}

/** The paired machines whose verified status advertises relaying this client. */
export function relayVouchingMachines(statuses: RuntimeStatuses): ReadonlySet<string> {
  const vouching = new Set<string>()
  for (const [environmentId, entry] of statuses) {
    if (vouchesForRelay(entry.snapshot)) {
      vouching.add(environmentId)
    }
  }
  return vouching
}

let stop: (() => void) | null = null

export function isWatchingRelayVouches(): boolean {
  return stop !== null
}

/** Installed once by the window that lists every host's catalogs. */
export function watchRelayVouchingMachines(reloadCatalogs: () => void): () => void {
  stop?.()
  const statuses = runtimeStatusSubscriptionsFor(useAppStore)
  let vouched = relayVouchingMachines(statuses.readStatuses())
  const stopStatuses = statuses.subscribeStatusChanges(() => {
    const previous = vouched
    vouched = relayVouchingMachines(statuses.readStatuses())
    let gained = false
    for (const id of vouched) {
      if (!previous.has(id)) {
        gained = true
        if (canRelayWslHosts(useAppStore.getState(), id)) {
          relistRecoveredWslMachine(id)
        }
      }
    }
    if (gained) {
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
