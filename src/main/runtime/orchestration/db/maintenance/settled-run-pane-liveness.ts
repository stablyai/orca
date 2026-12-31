import type { RuntimeStore } from '../../../construction/runtime-store-contract'

type SavedSleepingPanesStore = Pick<
  RuntimeStore,
  'getAllWorkspaceSessionPartitionIds' | 'getWorkspaceSession'
>

/** A saved resume record means the pane may still come back after a restart. */
export function hasSavedSleepingPane(
  store: SavedSleepingPanesStore | null | undefined,
  paneKey: string
): boolean {
  if (!store) {
    return false
  }
  return store
    .getAllWorkspaceSessionPartitionIds()
    .some((hostId) =>
      Boolean(store.getWorkspaceSession(hostId).sleepingAgentSessionsByPaneKey?.[paneKey])
    )
}
