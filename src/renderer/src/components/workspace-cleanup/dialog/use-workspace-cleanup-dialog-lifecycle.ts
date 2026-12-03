import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useAppStore } from '@/store'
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
import {
  useWorkspaceCleanupGitEvidence,
  type WorkspaceCleanupGitEvidenceState
} from '../candidate-evidence/use-workspace-cleanup-git-evidence'
import type { WorkspaceCleanupGroup } from '../../../../../shared/workspace-cleanup/workspace-cleanup-groups'

const WORKSPACE_CLEANUP_CLOSE_LINGER_MS = 300

export type WorkspaceCleanupDialogLifecycle = {
  open: boolean
  mountedContent: boolean
  loading: boolean
  closeModal: () => void
  /** Host-qualified row identities, not worktree ids (STA-4343). */
  selectedIds: Set<string>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  activeGroup: WorkspaceCleanupGroup
  setActiveGroup: Dispatch<SetStateAction<WorkspaceCleanupGroup>>
  expandedRowIds: Set<string>
  setExpandedRowIds: Dispatch<SetStateAction<Set<string>>>
  scrollPosition: { current: number }
  gitEvidence: WorkspaceCleanupGitEvidenceState
  removal: WorkspaceCleanupRemovalController
  startWorkspaceCleanupScan: (options?: { notifyWhenReady?: boolean }) => void
}

/** Keeps scan/removal ownership mounted while the closed dialog drops its projection tree. */
export function useWorkspaceCleanupDialogLifecycle(): WorkspaceCleanupDialogLifecycle {
  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const loading = useAppStore((s) => s.workspaceCleanupLoading)
  const open = activeModal === 'workspace-cleanup'
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [activeGroup, setActiveGroup] = useState<WorkspaceCleanupGroup>('nothing-local')
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(() => new Set())
  const scrollPosition = useRef(0)
  const scan = useAppStore((state) => state.workspaceCleanupScan)
  const gitEvidence = useWorkspaceCleanupGitEvidence({
    enabled: open,
    candidates: scan?.candidates ?? [],
    scannedAt: scan?.scannedAt ?? null
  })

  const deselectRemovedIdentities = useCallback((removedIdentities: readonly string[]) => {
    if (removedIdentities.length === 0) {
      return
    }
    setSelectedIds((current) => {
      const next = new Set(current)
      for (const identity of removedIdentities) {
        next.delete(identity)
      }
      return next
    })
  }, [])
  const removal = useWorkspaceCleanupRemoval({
    onDeselect: deselectRemovedIdentities,
    closeModal
  })
  const { removalInFlightRef, resetForReopen, resetRowFailures } = removal

  const onFreshOpen = useCallback(() => {
    // Reopening preserves in-flight batch progress but must drop stale agent-stop confirmation.
    resetForReopen()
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
  }, [resetForReopen])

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
    activeGroup,
    setActiveGroup,
    expandedRowIds,
    setExpandedRowIds,
    scrollPosition,
    gitEvidence,
    removal,
    startWorkspaceCleanupScan
  }
}
