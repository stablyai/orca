import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction
} from 'react'
import { toast } from 'sonner'
import {
  canQueueWorkspaceCleanupCandidate,
  WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS,
  type WorkspaceCleanupCandidate
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { WorkspaceCleanupFacets } from '../query/workspace-cleanup-facets'
import { formatVanishedSelectionNotice } from './workspace-cleanup-selection-model'

type BulkSelectionRow = Pick<WorkspaceCleanupFacets, 'candidate' | 'identity' | 'isSelectable'>

function countSelected(identities: readonly string[], selectedIds: ReadonlySet<string>): number {
  let count = 0
  for (const identity of identities) {
    if (selectedIds.has(identity)) {
      count += 1
    }
  }
  return count
}

/**
 * Selection bookkeeping for the displayed (held) rows.
 * - Bulk controls act on what is displayed: select-all adds bulk-selectable rows only (never
 *   manually excluded ones), while clearing removes every displayed check.
 * - A row a queue blocker makes undeletable is un-checked and stays un-checked; the user must
 *   tick it again if the blocker later clears. Confirmation still re-checks safety on its own.
 */
export function useWorkspaceCleanupBulkSelection({
  rows,
  matchedIdentities,
  selectedIds,
  setSelectedIds,
  deletingIdentities,
  removalInFlight,
  evidencedCandidates,
  candidateIdentities,
  loading
}: {
  rows: readonly BulkSelectionRow[]
  /** Rows matching the active filters; held rows that no longer match are never bulk-selected. */
  matchedIdentities: ReadonlySet<string>
  selectedIds: ReadonlySet<string>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  deletingIdentities: ReadonlySet<string>
  removalInFlight: boolean
  evidencedCandidates: readonly WorkspaceCleanupCandidate[]
  candidateIdentities: ReadonlySet<string>
  loading: boolean
}): {
  bulkSelectableCount: number
  selectedBulkCount: number
  selectedDisplayedCount: number
  toggleSelectAll: (selectAll: boolean) => void
} {
  // Track rows added by Select-all so fresh bot-hold exclusions prune bulk picks without overriding manual ticks.
  const bulkSelectedIdsRef = useRef(new Set<string>())
  const { unselectableIdentities, bulkExcludedIdentities } = useMemo(() => {
    const unselectable = new Set<string>()
    const bulkExcluded = new Set<string>()
    for (const candidate of evidencedCandidates) {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      if (!canQueueWorkspaceCleanupCandidate(candidate)) {
        unselectable.add(identity)
      }
      if (
        candidate.blockers.some((blocker) => WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS.has(blocker))
      ) {
        bulkExcluded.add(identity)
      }
    }
    return { unselectableIdentities: unselectable, bulkExcludedIdentities: bulkExcluded }
  }, [evidencedCandidates])

  useEffect(() => {
    for (const identity of bulkSelectedIdsRef.current) {
      if (!selectedIds.has(identity)) {
        bulkSelectedIdsRef.current.delete(identity)
      }
    }
  }, [selectedIds])

  const pruneStaleSelections = useEffectEvent(() => {
    const isDeleting = (identity: string): boolean => deletingIdentities.has(identity)
    // While a scan streams, an absent identity may simply not have arrived yet.
    const keep = (identity: string): boolean =>
      (loading || candidateIdentities.has(identity)) &&
      !isDeleting(identity) &&
      !unselectableIdentities.has(identity) &&
      !(bulkSelectedIdsRef.current.has(identity) && bulkExcludedIdentities.has(identity))
    const vanishedCount = loading
      ? 0
      : [...selectedIds].filter(
          (identity) => !candidateIdentities.has(identity) && !isDeleting(identity)
        ).length
    // Apply to the latest selection so a concurrent prune's removals are never restored.
    setSelectedIds((current) => {
      const next = new Set([...current].filter(keep))
      return next.size === current.size ? current : next
    })
    if (vanishedCount > 0) {
      toast.info(formatVanishedSelectionNotice(vanishedCount))
    }
  })
  useEffect(() => {
    pruneStaleSelections()
  }, [
    bulkExcludedIdentities,
    candidateIdentities,
    deletingIdentities,
    loading,
    unselectableIdentities
  ])

  const { bulkIdentities, displayedIdentities } = useMemo(() => {
    const bulk: string[] = []
    const displayed: string[] = []
    if (!removalInFlight) {
      for (const row of rows) {
        if (
          deletingIdentities.has(row.identity) ||
          !canQueueWorkspaceCleanupCandidate(row.candidate)
        ) {
          continue
        }
        displayed.push(row.identity)
        if (row.isSelectable && matchedIdentities.has(row.identity)) {
          bulk.push(row.identity)
        }
      }
    }
    return { bulkIdentities: bulk, displayedIdentities: displayed }
  }, [deletingIdentities, matchedIdentities, removalInFlight, rows])

  const toggleSelectAll = useCallback(
    (selectAll: boolean) => {
      setSelectedIds((current) => {
        const next = new Set(current)
        for (const identity of selectAll ? bulkIdentities : displayedIdentities) {
          if (selectAll) {
            if (!next.has(identity)) {
              bulkSelectedIdsRef.current.add(identity)
            }
            next.add(identity)
          } else {
            bulkSelectedIdsRef.current.delete(identity)
            next.delete(identity)
          }
        }
        return next
      })
    },
    [bulkIdentities, displayedIdentities, setSelectedIds]
  )

  return {
    bulkSelectableCount: bulkIdentities.length,
    selectedBulkCount: countSelected(bulkIdentities, selectedIds),
    selectedDisplayedCount: countSelected(displayedIdentities, selectedIds),
    toggleSelectAll
  }
}
