import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '../../../index'
import type { AppState } from '../../../types'
import type { AppStateView } from '../../../retained-views/app-state-view'
import {
  runtimeHostStatusEntry,
  runtimeStatusSubscriptionsFor,
  subscribeStoreWithStatuses,
  type RuntimeStatuses,
  type RuntimeStatusSubscriptions
} from './runtime-status-subscriptions'

export { runtimeHostStatusEntry, type RuntimeStatuses } from './runtime-status-subscriptions'

// Resolved on first use so modules that load before the store (or test doubles of it) never touch it.
export function appRuntimeStatusSubscriptions(): RuntimeStatusSubscriptions {
  return runtimeStatusSubscriptionsFor(useAppStore)
}

/** Every host's current status, read through the host status owner. */
export function readRuntimeStatuses(): RuntimeStatuses {
  return appRuntimeStatusSubscriptions().readStatuses()
}

/** One host's current status entry (including a viewed teammate's in-process view). */
export function readRuntimeHostStatusEntry(
  environmentId: string
): RuntimeEnvironmentStatus | undefined {
  return runtimeHostStatusEntry(readRuntimeStatuses(), environmentId)
}

/** Probes environments that have no status yet, e.g. one added by the CLI while the app is open. */
export function probeUnprobedRuntimeEnvironments(): void {
  const { runtimeEnvironments, refreshRuntimeEnvironmentStatus } = useAppStore.getState()
  const statuses = readRuntimeStatuses()
  for (const { id } of runtimeEnvironments) {
    if (!statuses.has(id)) {
      void refreshRuntimeEnvironmentStatus(id)
    }
  }
}

/** One callback per app store publication with the host statuses on each side of it. */
export function subscribeAppStoreWithStatuses(
  listener: (
    state: AppState,
    previous: AppState,
    statuses: RuntimeStatuses,
    previousStatuses: RuntimeStatuses
  ) => void
): () => void {
  return subscribeStoreWithStatuses(useAppStore, listener)
}

const retainedStatusesByView = new WeakMap<AppStateView, RuntimeStatuses>()

/** Freezes the host statuses a retained view shows, captured with its app state snapshot. */
export function retainRuntimeStatusesForView(view: AppStateView, statuses: RuntimeStatuses): void {
  retainedStatusesByView.set(view, statuses)
}

/** Host statuses as a view sees them: frozen for a retained view, live for the app store. */
export function readRuntimeStatusesForView(view: AppStateView): RuntimeStatuses {
  return retainedStatusesByView.get(view) ?? runtimeStatusSubscriptionsFor(view).readStatuses()
}
