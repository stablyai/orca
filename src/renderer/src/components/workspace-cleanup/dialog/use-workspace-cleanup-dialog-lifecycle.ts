import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import { useAppStore } from '@/store'
import { canQueueWorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  useWorkspaceCleanupRemoval,
  type WorkspaceCleanupRemovalController
} from '../removal/use-workspace-cleanup-removal'
import {
  getWorkspaceCleanupRunPhase,
  useWorkspaceCleanupRunStore
} from '../removal/run/workspace-cleanup-run-store'
import { WORKSPACE_CLEANUP_RUN_VIEW_MODAL_DATA } from '../removal/run/workspace-cleanup-run-view'
import { useWorkspaceCleanupScanLifecycle } from '../scanning/use-workspace-cleanup-scan-lifecycle'

const WORKSPACE_CLEANUP_CLOSE_LINGER_MS = 300

export type WorkspaceCleanupDialogLifecycle = {
  open: boolean
  mountedContent: boolean
  loading: boolean
  closeModal: () => void
  /** Host-qualified row identities, not worktree ids (STA-4343). */
  selectedIds: Set<string>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  /** Rows Select-all ticked; lives with the selection so it survives close and reopen. */
  bulkPickedRef: RefObject<Set<string>>
  /** True when reopening reused a scan while keeping prior row selections. */
  selectionsKept: boolean
  /** Timestamp of the latest dialog open; keeps relative labels stable across renders. */
  openedAt: number
  removal: WorkspaceCleanupRemovalController
  startWorkspaceCleanupScan: (options?: { notifyWhenReady?: boolean }) => void
}

function removeSetMembers(current: Set<string>, removedIdentities: readonly string[]): Set<string> {
  if (current.size === 0 || !removedIdentities.some((identity) => current.has(identity))) {
    return current
  }
  const next = new Set(current)
  for (const identity of removedIdentities) {
    next.delete(identity)
  }
  return next
}

/** Keeps scan/removal and review selection ownership mounted while the closed dialog drops its projection tree. */
export function useWorkspaceCleanupDialogLifecycle(): WorkspaceCleanupDialogLifecycle {
  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const loading = useAppStore((s) => s.workspaceCleanupLoading)
  const open = activeModal === 'workspace-cleanup'
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const bulkPickedRef = useRef(new Set<string>())
  const [selectionsKept, setSelectionsKept] = useState(false)
  const [openedAt, setOpenedAt] = useState(() => Date.now())

  useEffect(() => {
    if (loading || selectedIds.size === 0) {
      setSelectionsKept(false)
    }
  }, [loading, selectedIds.size])

  const clearSelection = useCallback(() => {
    setSelectedIds((current) => (current.size === 0 ? current : new Set()))
  }, [])

  const deselectRemovedIdentities = useCallback((removedIdentities: readonly string[]) => {
    if (removedIdentities.length === 0) {
      return
    }
    setSelectedIds((current) => removeSetMembers(current, removedIdentities))
  }, [])

  const removal = useWorkspaceCleanupRemoval({
    onDeselect: deselectRemovedIdentities,
    onBatchComplete: clearSelection,
    closeModal
  })
  const { removalInFlightRef, resetForReopen, resetRowFailures } = removal

  const onFreshOpen = useCallback(() => {
    // Reopening preserves in-flight batch progress and review selections, but drops stale agent-stop confirmation.
    resetForReopen()
    setOpenedAt(Date.now())
    // Why: count only picks that are still deletable; stale ids must not claim a kept selection.
    const reusedCandidates = useAppStore.getState().workspaceCleanupScan?.candidates ?? []
    setSelectionsKept(
      reusedCandidates.some(
        (candidate) =>
          canQueueWorkspaceCleanupCandidate(candidate) &&
          selectedIds.has(getWorkspaceCleanupCandidateIdentity(candidate))
      )
    )
    // A finished run stays until dismissed, but only the card's Show reopens it; a fresh open starts clean.
    const { run, dismissRun } = useWorkspaceCleanupRunStore.getState()
    if (
      run &&
      getWorkspaceCleanupRunPhase(run) === 'finished' &&
      useAppStore.getState().modalData[WORKSPACE_CLEANUP_RUN_VIEW_MODAL_DATA.key] !==
        WORKSPACE_CLEANUP_RUN_VIEW_MODAL_DATA.value
    ) {
      dismissRun()
    }
  }, [resetForReopen, selectedIds])

  const { startWorkspaceCleanupScan } = useWorkspaceCleanupScanLifecycle({
    open,
    loading,
    removalInFlight: removal.removalInFlight,
    removalInFlightRef,
    resetRowFailures,
    onFreshOpen
  })
  const [mountedContent, setMountedContent] = useState(open)
  useEffect(() => {
    if (open) {
      setMountedContent(true)
      return
    }
    const timer = window.setTimeout(
      () => setMountedContent(false),
      WORKSPACE_CLEANUP_CLOSE_LINGER_MS
    )
    return () => window.clearTimeout(timer)
  }, [open])

  return {
    open,
    mountedContent,
    loading,
    closeModal,
    selectedIds,
    setSelectedIds,
    bulkPickedRef,
    selectionsKept,
    openedAt,
    removal,
    startWorkspaceCleanupScan
  }
}
