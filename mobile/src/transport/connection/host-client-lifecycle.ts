import type {
  HostClientAcquisition,
  HostClientAcquisitionRegistry
} from './host-client-acquisition-registry'
import type { HostClientOpenRegistry } from './host-client-open-registry'
import type { HostOpenRetryScheduler } from './host-open-retry-scheduler'
import type { HostClientStoreEntry } from './host-entry-opener'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { CloseEntryOptions } from './host-client-context-state'

export type HostClientLifecycleRefs = {
  store: Map<string, HostClientStoreEntry>
  pendingOpens: HostClientOpenRegistry
  retryScheduler: HostOpenRetryScheduler | null
  acquisitions: HostClientAcquisitionRegistry
  pendingAcquisitions: Map<string, number>
  manualDemand: Set<string>
  primedHosts: Map<string, HostProfile>
  disabledAutoConnectHosts: Set<string>
  preferenceRevisions: Map<string, number>
  previouslyConnectedHosts: Set<string>
  notifyHostState: (hostId: string, state: ConnectionState) => void
  notifyAllHosts: () => void
}

export function holdHostClientEntry(
  entry: HostClientStoreEntry,
  acquisitionCount: number,
  allowRetry: boolean
): void {
  entry.refCount = acquisitionCount
  entry.client.setHeld?.(acquisitionCount > 0 && allowRetry)
}

export function closeHostClientEntry(
  state: HostClientLifecycleRefs,
  hostId: string,
  options: CloseEntryOptions
): void {
  const entry = state.store.get(hostId)
  const acquisitionCount = state.acquisitions.count(hostId)
  state.pendingOpens.cancel(hostId)
  state.retryScheduler?.cancel(hostId)
  if (options.preserveAcquisitions && acquisitionCount > 0) {
    state.pendingAcquisitions.set(hostId, acquisitionCount)
  } else {
    state.acquisitions.clear(hostId)
    state.pendingAcquisitions.delete(hostId)
  }
  if (!options.preserveAcquisitions) {
    state.manualDemand.delete(hostId)
  }
  if (options.forgetPrimedHost) {
    state.primedHosts.delete(hostId)
    if (!options.preserveAcquisitions) {
      state.previouslyConnectedHosts.delete(hostId)
    }
  }
  entry?.unsubState()
  entry?.unsubConnectionPath()
  state.store.delete(hostId)
  entry?.client.close()
  state.notifyHostState(hostId, 'disconnected')
  state.notifyAllHosts()
}

export function clearHostClientProviderState(
  state: HostClientLifecycleRefs,
  closeEntry: (hostId: string, options: CloseEntryOptions) => void
): void {
  state.pendingOpens.cancelAll()
  state.retryScheduler?.cancelAll()
  state.acquisitions.clearAll()
  state.manualDemand.clear()
  state.disabledAutoConnectHosts.clear()
  state.preferenceRevisions.clear()
  state.pendingAcquisitions.clear()
  for (const [hostId] of state.store) {
    closeEntry(hostId, { forgetPrimedHost: true, preserveAcquisitions: false })
  }
}

export function releaseHostClientAcquisition(
  state: HostClientLifecycleRefs,
  canDialHost: (hostId: string) => boolean,
  closeEntry: (hostId: string, options: CloseEntryOptions) => void,
  hostId: string,
  acquisition: HostClientAcquisition,
  closeWhenUnused: boolean
): void {
  const hadActive = state.acquisitions.activeCount(hostId) > 0
  const acquisitionCount = state.acquisitions.release(hostId, acquisition)
  if (acquisitionCount === null) {
    if (closeWhenUnused && state.acquisitions.count(hostId) === 0) {
      closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
    }
    return
  }
  const lastActiveLeft = hadActive && state.acquisitions.activeCount(hostId) === 0
  const entry = state.store.get(hostId)
  if (entry) {
    if (closeWhenUnused && acquisitionCount === 0) {
      closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
    } else if (lastActiveLeft && !canDialHost(hostId)) {
      // Last active screen left a disabled host: close it so passive/revival paths never redial it.
      closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: true })
    } else {
      holdHostClientEntry(entry, acquisitionCount, canDialHost(hostId))
    }
    return
  }
  if (acquisitionCount > 0) {
    state.pendingAcquisitions.set(hostId, acquisitionCount)
    if (!canDialHost(hostId)) {
      state.pendingOpens.cancel(hostId)
      state.retryScheduler?.cancel(hostId)
      state.notifyHostState(hostId, 'disconnected')
      state.notifyAllHosts()
    }
  } else if (closeWhenUnused) {
    closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
  } else {
    state.pendingAcquisitions.delete(hostId)
    if (!state.manualDemand.has(hostId)) {
      state.pendingOpens.cancel(hostId)
      state.retryScheduler?.cancel(hostId)
    }
  }
}

export function reviveHostClientEntries(
  pendingAcquisitions: ReadonlyMap<string, number>,
  retryScheduler: HostOpenRetryScheduler | null,
  entries: ReadonlyMap<string, HostClientStoreEntry>,
  reason: 'app-resume' | 'network-change',
  recordRevival: (hostId: string, reason: 'app-resume' | 'network-change') => void,
  canReviveHost: (hostId: string) => boolean
): void {
  for (const hostId of pendingAcquisitions.keys()) {
    retryScheduler?.expedite(hostId)
  }
  for (const [hostId, entry] of entries) {
    if (!canReviveHost(hostId)) {
      continue
    }
    recordRevival(hostId, reason)
    try {
      entry.client.notifyForeground(reason)
    } catch {
      // One broken physical session must not block recovery for other hosts.
    }
  }
}
