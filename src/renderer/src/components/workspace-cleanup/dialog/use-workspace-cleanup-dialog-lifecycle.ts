import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupGroup } from '../../../../../shared/workspace-cleanup/workspace-cleanup-groups'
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
import { appStoreActions } from '@/store/actions'

const WORKSPACE_CLEANUP_CLOSE_LINGER_MS = 300

export type WorkspaceCleanupDialogLifecycle = {
  open: boolean
  mountedContent: boolean
  loading: boolean
  closeModal: () => void
  /** Host-qualified row identities, not worktree ids (STA-4343). */
  selectedIds: Set<string>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  clearSelection: () => void
  /** Host-qualified row identities preserved across close/reopen. */
  expandedRowIds: Set<string>
  setExpandedRowIds: Dispatch<SetStateAction<Set<string>>>
  /** True when reopening reused a scan while keeping prior row selections. */
  selectionsKept: boolean
  /** Timestamp of the latest dialog open; keeps relative labels stable across renders. */
  openedAt: number
  activeGroup: WorkspaceCleanupGroup
  setActiveGroup: Dispatch<SetStateAction<WorkspaceCleanupGroup>>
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
  const closeModal = appStoreActions.closeModal
  const loading = useAppStore((s) => s.workspaceCleanupLoading)
  const scan = useAppStore((s) => s.workspaceCleanupScan)
  const open = activeModal === 'workspace-cleanup'
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(() => new Set())
  const [selectionsKept, setSelectionsKept] = useState(false)
  const [openedAt, setOpenedAt] = useState(() => Date.now())
  const [activeGroup, setActiveGroup] = useState<WorkspaceCleanupGroup>('nothing-local')

  useEffect(() => {
    if (loading || selectedIds.size === 0) {
      setSelectionsKept(false)
    }
  }, [loading, selectedIds.size])

  useEffect(() => {
    if (loading || scan === null) {
      return
    }
    setExpandedRowIds((current) => {
      if (current.size === 0) {
        return current
      }
      const candidateIdentities = new Set(scan.candidates.map(getWorkspaceCleanupCandidateIdentity))
      const next = new Set([...current].filter((identity) => candidateIdentities.has(identity)))
      return next.size === current.size ? current : next
    })
  }, [loading, scan])

  const clearSelection = useCallback(() => {
    setSelectedIds((current) => (current.size === 0 ? current : new Set()))
  }, [])

  const deselectRemovedIdentities = useCallback((removedIdentities: readonly string[]) => {
    if (removedIdentities.length === 0) {
      return
    }
    setSelectedIds((current) => removeSetMembers(current, removedIdentities))
    setExpandedRowIds((current) => removeSetMembers(current, removedIdentities))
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
    setSelectionsKept(useAppStore.getState().workspaceCleanupScan !== null && selectedIds.size > 0)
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
  }, [resetForReopen, selectedIds.size])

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
    clearSelection,
    expandedRowIds,
    setExpandedRowIds,
    selectionsKept,
    openedAt,
    activeGroup,
    setActiveGroup,
    removal,
    startWorkspaceCleanupScan
  }
}
