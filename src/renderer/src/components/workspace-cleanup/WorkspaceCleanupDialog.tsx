import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useAppStore } from '@/store'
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
import { applyWorkspaceCleanupGitEvidence } from './candidate-evidence/workspace-cleanup-git-evidence'
import {
  useWorkspaceCleanupDialogLifecycle,
  type WorkspaceCleanupDialogLifecycle
} from './dialog/use-workspace-cleanup-dialog-lifecycle'
import { useWorkspaceCleanupGitEvidence } from './candidate-evidence/use-workspace-cleanup-git-evidence'
import { canQueueWorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { pruneWorkspaceCleanupSelection } from './browse/workspace-cleanup-presets'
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
  bulkPickedRef,
  selectionsKept,
  openedAt,
  removal,
  startWorkspaceCleanupScan
}: WorkspaceCleanupDialogLifecycle): React.JSX.Element {
  const scan = useAppStore((s) => s.workspaceCleanupScan)
  const scanRevision = useAppStore((s) => s.workspaceCleanupScanRevision)
  const scanProgress = useAppStore((s) => s.workspaceCleanupProgress)
  const error = useAppStore((s) => s.workspaceCleanupError)
  const repos = useAppStore((s) => s.repos)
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
  // Runs on every step, so a pick that turns unsafe is dropped during confirmation too.
  useEffect(() => {
    if (!scan) {
      return
    }
    setSelectedIds((current) => {
      const next = pruneWorkspaceCleanupSelection(current, evidencedCandidates, {
        loading,
        bulkPicked: bulkPickedRef.current,
        isBusy: (identity) => Boolean(deletionPhaseByIdentity[identity])
      })
      return next.size === current.size ? current : next
    })
  }, [bulkPickedRef, deletionPhaseByIdentity, evidencedCandidates, loading, scan, setSelectedIds])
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
  const liveConfirmCandidates = useMemo(() => {
    const confirmIds = new Set(
      (removal.confirming ? removal.confirmCandidates : []).map(
        getWorkspaceCleanupCandidateIdentity
      )
    )
    return evidencedCandidates.filter((candidate) => {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      return (
        confirmIds.has(identity) &&
        canQueueWorkspaceCleanupCandidate(candidate) &&
        !deletionPhaseByIdentity[identity]
      )
    })
  }, [deletionPhaseByIdentity, evidencedCandidates, removal.confirmCandidates, removal.confirming])

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && closeModal()}>
      <DialogContent
        showCloseButton={false}
        size="flush"
        className="flex h-[min(720px,90vh)] w-[calc(100vw-3rem)] max-w-[calc(100vw-3rem)] flex-col overflow-hidden sm:w-[640px] sm:max-w-[640px]"
      >
        {removal.agentStopRequest ? (
          <WorkspaceCleanupConfirmStopAgents
            request={removal.agentStopRequest}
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
            selectedIds={selectedIds}
            setSelectedIds={setSelectedIds}
            bulkPickedRef={bulkPickedRef}
            deletionPhaseByIdentity={deletionPhaseByIdentity}
            rowFailures={removal.rowFailures}
            deleteBlocked={removal.removalInFlight}
            header={{
              scannedAt: scan?.scannedAt,
              now,
              selectionsKept,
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
