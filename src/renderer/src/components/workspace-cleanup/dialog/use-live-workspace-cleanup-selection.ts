import { useEffect, useMemo } from 'react'
import type {
  WorkspaceCleanupCandidate,
  WorkspaceCleanupScanResult
} from '#shared/workspace-cleanup/workspace-cleanup'
import { pruneWorkspaceCleanupSelection } from '../browse/workspace-cleanup-presets'
import type { WorkspaceCleanupDialogLifecycle } from './use-workspace-cleanup-dialog-lifecycle'

/** The ticked rows that are still safe to delete; ticks that turned unsafe are dropped for good. */
export function useLiveWorkspaceCleanupSelection({
  scan,
  loading,
  evidencedCandidates,
  deletionPhaseByIdentity,
  selectedIds,
  setSelectedIds,
  bulkPickedIds,
  setBulkPickedIds
}: {
  scan: WorkspaceCleanupScanResult | null
  evidencedCandidates: readonly WorkspaceCleanupCandidate[]
  deletionPhaseByIdentity: Readonly<Record<string, 'queued' | 'deleting'>>
} & Pick<
  WorkspaceCleanupDialogLifecycle,
  'loading' | 'selectedIds' | 'setSelectedIds' | 'bulkPickedIds' | 'setBulkPickedIds'
>): Set<string> {
  // Pruned during render so confirmation never sees a pick that just turned unsafe.
  const liveSelection = useMemo(
    () =>
      scan
        ? pruneWorkspaceCleanupSelection(selectedIds, evidencedCandidates, {
            loading,
            bulkPicked: bulkPickedIds,
            isBusy: (identity) => Boolean(deletionPhaseByIdentity[identity])
          })
        : selectedIds,
    [bulkPickedIds, deletionPhaseByIdentity, evidencedCandidates, loading, scan, selectedIds]
  )
  useEffect(() => {
    if (liveSelection.size !== selectedIds.size) {
      setSelectedIds(liveSelection)
    }
    setBulkPickedIds((current) => {
      const next = new Set([...current].filter((identity) => liveSelection.has(identity)))
      return next.size === current.size ? current : next
    })
  }, [liveSelection, selectedIds, setBulkPickedIds, setSelectedIds])
  return liveSelection
}
