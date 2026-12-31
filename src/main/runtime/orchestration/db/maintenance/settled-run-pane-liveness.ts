import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { isEquivalentPaneKey } from '../pane-key-match'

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
  const movable = parsePaneKey(paneKey) !== null
  return store.getAllWorkspaceSessionPartitionIds().some((hostId) => {
    const slept = store.getWorkspaceSession(hostId).sleepingAgentSessionsByPaneKey
    if (!slept) {
      return false
    }
    if (slept[paneKey]) {
      return true
    }
    // A pane moved to another tab keeps its leaf, and its record follows it there.
    return (
      movable &&
      Object.keys(slept).some((key) => Boolean(slept[key]) && isEquivalentPaneKey(key, paneKey))
    )
  })
}
