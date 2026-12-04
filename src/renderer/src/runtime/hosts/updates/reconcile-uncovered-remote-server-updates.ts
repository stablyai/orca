import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useAppStore } from '@/store/index'
import type { RemoteServerUpdatesSlice } from '@/store/slices/runtime-host-updates/remote-server-updates'

export type UncoveredRemoteServerUpdateReconcileOptions = {
  refresh: RemoteServerUpdatesSlice['refreshRemoteServerUpdates']
  /** Specific host IDs to ensure are covered; omit to cover every listed remote server. */
  requestedIds?: readonly string[]
  /** Called once when the initial join (and any bounded follow-up) finishes while still active. */
  onSettled?: () => void
}

function findUncoveredListedIds(requestedIds?: readonly string[]): string[] {
  const { remoteServerUpdates: updates, runtimeEnvironments: listed } = useAppStore.getState()
  const listedIds = new Set<string>()
  for (const environment of listed) {
    if (isListedRemoteServer(environment)) {
      listedIds.add(environment.id)
    }
  }
  const candidates = requestedIds ?? [...listedIds]
  return candidates.filter((id) => {
    if (!listedIds.has(id)) {
      return false
    }
    const existing = updates.get(id)
    return !existing || existing.phase === 'checking'
  })
}

/**
 * Joins an in-flight remote-server update refresh (or starts one when idle), then reconciles any
 * still-uncovered listed hosts once with a bounded, cancellable follow-up. Returns a cancel fn.
 */
export function joinAndReconcileRemoteServerUpdates({
  refresh,
  requestedIds,
  onSettled
}: UncoveredRemoteServerUpdateReconcileOptions): () => void {
  let cancelled = false
  const finish = (): void => {
    if (!cancelled) {
      onSettled?.()
    }
  }
  const reconcile = (didReject: boolean, settledCheckPresent: boolean): void => {
    if (cancelled) {
      return
    }
    const uncovered = findUncoveredListedIds(requestedIds)
    if (uncovered.length > 0) {
      void refresh(undefined, {
        environmentIds: uncovered,
        preserveFailureDetails: true
      }).then(finish, finish)
      return
    }
    // If joining skipped because an update batch was running and the catalog wasn't loaded yet,
    // enqueue one full passive refresh to drain when the batch finishes.
    if (
      !didReject &&
      !settledCheckPresent &&
      requestedIds === undefined &&
      useAppStore.getState().remoteServerUpdatesRunning
    ) {
      void refresh(undefined, { preserveFailureDetails: true }).then(finish, finish)
      return
    }
    finish()
  }

  void refresh(undefined, { joinInFlight: true, preserveFailureDetails: true }).then(
    (check) => reconcile(false, check !== undefined),
    () => reconcile(true, false)
  )

  return () => {
    cancelled = true
  }
}
