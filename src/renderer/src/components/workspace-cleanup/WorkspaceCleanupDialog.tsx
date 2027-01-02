import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { ignoreRepeatedClick } from '@/components/ui/held-key-guard'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { WorkspaceCleanupConfirmStep } from './removal/workspace-cleanup-confirm-step'
import { WorkspaceCleanupRunStep } from './removal/run/workspace-cleanup-run-step'
import { useWorkspaceCleanupRunStore } from './removal/run/workspace-cleanup-run-store'
import {
  focusWorkspaceCleanupConfirmOpener,
  type WorkspaceCleanupConfirmOpener
} from './dialog/workspace-cleanup-confirm-opener-focus'
import { WorkspaceCleanupConfirmStopAgents } from './removal/agent-consent/workspace-cleanup-confirm-stop-agents'
import {
  getWorkspaceCleanupDeletionPhaseByIdentity,
  selectWorkspaceCleanupDeletionPhases
} from './removal/workspace-cleanup-deletion-phases'
import { WorkspaceCleanupDialogBanners } from './dialog/workspace-cleanup-dialog-notices'
import { formatWorkspaceCleanupScanNotice } from './scanning/workspace-cleanup-scan-notice'
import { applyWorkspaceCleanupGitEvidence } from '@/store/slices/workspace-cleanup/workspace-cleanup-git-evidence'
import {
  useWorkspaceCleanupDialogLifecycle,
  type WorkspaceCleanupDialogLifecycle
} from './dialog/use-workspace-cleanup-dialog-lifecycle'
import { useWorkspaceCleanupGitEvidence } from './candidate-evidence/use-workspace-cleanup-git-evidence'
import {
  getLiveWorkspaceCleanupConfirmCandidates,
  pruneWorkspaceCleanupSelection
} from './browse/workspace-cleanup-presets'
import {
  DEFAULT_WORKSPACE_CLEANUP_PICK_VIEW,
  WorkspaceCleanupPickStep
} from './dialog/workspace-cleanup-pick-step'

export default function WorkspaceCleanupDialog(): React.JSX.Element | null {
  const lifecycle = useWorkspaceCleanupDialogLifecycle()
  if (!lifecycle.mountedContent) {
    return null
  }
  return <WorkspaceCleanupDialogContent {...lifecycle} />
}

function WorkspaceCleanupDialogContent({
  open,
  loading,
  closeModal,
  selectedIds,
  setSelectedIds,
  bulkPickedIds,
  setBulkPickedIds,
  selectionsKept,
  openedAt,
  removal,
  startWorkspaceCleanupScan
}: WorkspaceCleanupDialogLifecycle): React.JSX.Element {
  const scan = useAppStoreKey('workspaceCleanupScan')
  const scanRevision = useAppStoreKey('workspaceCleanupScanRevision')
  const scanProgress = useAppStoreKey('workspaceCleanupProgress')
  const error = useAppStoreKey('workspaceCleanupError')
  const repos = useAppStoreKey('repos')
  const genericDeletionPhaseByWorktreeId = useAppStore(
    useShallow(selectWorkspaceCleanupDeletionPhases)
  )
  // Why local state: this content unmounts on close, so every open starts on All.
  const [view, setView] = useState(DEFAULT_WORKSPACE_CLEANUP_PICK_VIEW)
  // Why: closing lingers 300ms mounted, so a quick reopen must reset the view itself.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setView(DEFAULT_WORKSPACE_CLEANUP_PICK_VIEW)
    }
  }
  const run = useWorkspaceCleanupRunStore((s) => s.run)
  const dismissRun = useWorkspaceCleanupRunStore((s) => s.dismissRun)
  const candidates = useMemo(() => scan?.candidates ?? [], [scan?.candidates])
  const deletionPhaseByIdentity = useMemo(
    () =>
      getWorkspaceCleanupDeletionPhaseByIdentity(
        candidates,
        removal.deletionPhaseByIdentity,
        genericDeletionPhaseByWorktreeId
      ),
    [candidates, genericDeletionPhaseByWorktreeId, removal.deletionPhaseByIdentity]
  )
  // Fill deferred broad-scan Git reads while open so every row gets evidence.
  const gitEvidence = useWorkspaceCleanupGitEvidence({
    enabled: open,
    candidates,
    scannedAt: scan?.scannedAt ?? null,
    scanRevision
  })
  const evidencedCandidates = useMemo(
    () => applyWorkspaceCleanupGitEvidence(candidates, gitEvidence.evidenceByIdentity),
    [candidates, gitEvidence.evidenceByIdentity]
  )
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
  // Use the newer of scan/open time: stable across renders without aging a fresh scan back to stale hydration.
  const now = Math.max(scan?.scannedAt ?? 0, openedAt)
  const scanNoticeMessage = useMemo(
    () =>
      formatWorkspaceCleanupScanNotice(
        scan?.errors ?? [],
        new Map(repos.map((repo) => [repo.id, repo.displayName || repo.path]))
      ),
    [repos, scan?.errors]
  )
  // Back returns focus to whichever control opened confirmation.
  const confirmOpenerRef = useRef<WorkspaceCleanupConfirmOpener | null>(null)
  // Re-resolve against live rows so a stale snapshot never reaches a delete.
  const liveConfirmCandidates = useMemo(
    () =>
      getLiveWorkspaceCleanupConfirmCandidates(
        removal.confirming ? removal.confirmCandidates : [],
        evidencedCandidates,
        liveSelection
      ),
    [evidencedCandidates, liveSelection, removal.confirmCandidates, removal.confirming]
  )

  // The stop-agents screen lists only rows that are still live picks; a retry keeps its own row.
  const stopRequest = useMemo(() => {
    const request = removal.agentStopRequest
    return request && !request.unverifiedCandidate
      ? {
          ...request,
          candidates: getLiveWorkspaceCleanupConfirmCandidates(
            request.candidates,
            liveConfirmCandidates,
            liveSelection
          )
        }
      : request
  }, [liveConfirmCandidates, liveSelection, removal.agentStopRequest])
  const stopEmptied =
    stopRequest !== null && !stopRequest.unverifiedCandidate && stopRequest.candidates.length === 0
  const { backToList, cancelStopAgents } = removal
  const nothingLeftToConfirm = liveConfirmCandidates.length === 0
  useEffect(() => {
    if (!stopEmptied) {
      return
    }
    // Why: with nothing left to delete, go back to the list (ticks kept) instead of a dead-end prompt.
    if (nothingLeftToConfirm) {
      backToList()
    } else {
      cancelStopAgents()
    }
  }, [backToList, cancelStopAgents, nothingLeftToConfirm, stopEmptied])

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && closeModal()}>
      <DialogContent
        showCloseButton={false}
        size="flush"
        className="flex h-[min(720px,90vh)] w-[calc(100vw-3rem)] max-w-[calc(100vw-3rem)] flex-col overflow-hidden sm:w-[640px] sm:max-w-[640px]"
        // "Delete permanently" takes the place of the list's Delete button.
        // Mouse down too: it would move the focus there, for the next Enter.
        onMouseDownCapture={ignoreRepeatedClick}
        onClickCapture={ignoreRepeatedClick}
      >
        {stopRequest && !stopEmptied ? (
          <WorkspaceCleanupConfirmStopAgents
            request={stopRequest}
            onBack={removal.cancelStopAgents}
            onConfirm={() => removal.confirmStopAgents(liveConfirmCandidates)}
          />
        ) : run ? (
          <WorkspaceCleanupRunStep
            run={run}
            now={now}
            onDeleteAnyway={removal.confirmUnverifiedRemoval}
            onClose={closeModal}
            onDone={() => dismissRun(run.id)}
          />
        ) : removal.confirming ? (
          <WorkspaceCleanupConfirmStep
            candidates={liveConfirmCandidates}
            now={now}
            onBack={() => {
              removal.backToList()
              focusWorkspaceCleanupConfirmOpener(confirmOpenerRef.current)
            }}
            onClose={closeModal}
            onConfirm={() => removal.confirmRemove(liveConfirmCandidates)}
          />
        ) : (
          <WorkspaceCleanupPickStep
            candidates={evidencedCandidates}
            now={now}
            loading={loading}
            view={view}
            onViewChange={setView}
            selectedIds={liveSelection}
            setSelectedIds={setSelectedIds}
            setBulkPickedIds={setBulkPickedIds}
            deletionPhaseByIdentity={deletionPhaseByIdentity}
            rowFailures={removal.rowFailures}
            deleteBlocked={removal.removalInFlight}
            header={{
              scannedAt: scan?.scannedAt,
              now,
              selectionsKept: selectionsKept && liveSelection.size > 0,
              checking: gitEvidence.pendingWorktreeIds.size > 0,
              onRefresh: () => startWorkspaceCleanupScan({ notifyWhenReady: true })
            }}
            banners={
              <WorkspaceCleanupDialogBanners
                initialLoading={loading && candidates.length === 0}
                progress={scanProgress}
                error={error}
                scanNoticeMessage={scanNoticeMessage}
              />
            }
            onClose={closeModal}
            onDelete={(selected) => {
              confirmOpenerRef.current = { kind: 'bulk' }
              removal.openConfirmRemove(selected)
            }}
            onDeleteAnyway={removal.confirmUnverifiedRemoval}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
