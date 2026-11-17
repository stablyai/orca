// "Move to this computer" for an Orca Cloud workspace: wake it if asleep, pack and download over
// orcad, create the local workspace through the ordinary create path (reusing the transferred
// branch), apply the uncommitted work and chats, then open it. The cloud workspace is left as is.
// Progress, success and failure render in the move's progress card (orca-cloud-move-store).
// Cancel is honoured while waking, packing and downloading; from the branch import on it isn't.
import { toast } from 'sonner'
import { claimMoveRun, releaseMoveRun } from '@/lib/orca-cloud/orca-cloud-move-run'
import { translate } from '@/i18n/i18n'
import { cloudWorkspaceTarget } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { useAppStore } from '@/store'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { suspendEphemeralVmWorkspace } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { getCloudWorkspaceSnapshot } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { setCloudWorkspacePending } from '@/lib/orca-cloud/orca-cloud-workspace-actions'
import {
  getCloudMoveState,
  noteCloudWorkspaceMoved,
  setCloudMoveState,
  type CloudMoveStep
} from '@/lib/orca-cloud/orca-cloud-move-store'
import type {
  CloudTransferPrepared,
  CloudTransferProgressEvent
} from '../../../shared/hosted-sandbox/cloud-transfer-api'

const STEP_OF_PHASE: Partial<Record<CloudTransferProgressEvent['phase'], CloudMoveStep>> = {
  packing: 'packing',
  downloading: 'downloading',
  importing: 'downloading',
  'creating-worktree': 'creating',
  applying: 'applying'
}

/** A move that hasn't settled by now is reported as failed (the pack or download stalled). */
export const MOVE_TIMEOUT_MS = 15 * 60_000

/** Thrown inside the run once Cancel has been honoured. */
class MoveCancelled extends Error {}

// The running move's Cancel; null when no move runs or Cancel is no longer offered.
let cancelRunning: (() => void) | null = null

/** Cancel on the progress card: stops the move and removes what it left on this computer. */
export function cancelOrcaCloudTransfer(): void {
  cancelRunning?.()
}

/** Ends the cloud workspace's "moving" hold, unless something else (archive) took it since. */
function releaseMoveHold(workspaceId: string): void {
  if (getCloudWorkspaceSnapshot().pending[workspaceId] === 'move') {
    setCloudWorkspacePending(workspaceId, null)
  }
}

export async function runOrcaCloudTransferToLocal(
  workspaceId: string,
  name: string,
  options: {
    archiveAfter?: boolean
    onArchive?: (workspaceId: string, name: string) => void
  } = {}
): Promise<void> {
  const api = window.api?.orcaCloudWorkspace
  // One move at a time: a second click (or a retry racing the first) must not start another pack.
  if (!api?.prepareTransferToLocal) {
    return
  }
  const run = claimMoveRun()
  if (run === null) {
    return
  }
  // An archived workspace is unarchived to copy it and archived again after (main says so).
  let archiveAfter = options.archiveAfter ?? false
  const startedAt = Date.now()
  let step: CloudMoveStep = 'packing'
  let skipped: CloudMoveStep[] = ['waking']
  let bytes: number | null = null
  let totalBytes: number | null = null
  let timedOut = false
  let localWorktreeId: string | null = null
  let retry: { prepared: CloudTransferPrepared; worktreePath: string } | null = null
  let cancel: 'available' | 'cancelling' | null = 'available'
  let cancelled = false
  // Set while waking: the workspace was asleep, so a cancelled move puts it back to sleep.
  let wokeIt = false
  // Set when this move unarchived it: a cancelled move archives it again.
  let unarchivedIt = false
  const isMinimized = (): boolean => {
    const current = getCloudMoveState()
    return current.stage !== 'closed' && current.stage !== 'confirm' && current.minimized
  }
  const throwIfCancelled = (): void => {
    if (cancelled) {
      throw new MoveCancelled()
    }
  }
  const publish = (): void => {
    if (timedOut) {
      return
    }
    const previous = getCloudMoveState()
    setCloudMoveState({
      stage: 'running',
      workspaceId,
      name,
      step,
      skipped,
      startedAt,
      bytes,
      totalBytes,
      archiveAfter,
      cancel,
      minimized: previous.stage === 'running' ? previous.minimized : false
    })
  }
  /** No more Cancel from here (the branch import began, or the local workspace is next). */
  const closeCancel = (): void => {
    if (cancel === 'available') {
      cancel = null
      cancelRunning = null
    }
  }
  cancelRunning = () => {
    if (cancel !== 'available') {
      return
    }
    cancel = 'cancelling'
    cancelled = true
    publish()
    // Main stops a pack or download in flight and deletes its files; while waking there is none
    // yet, and the run stops when the wake returns. False: the import already began, carry on.
    void api.cancelTransferToLocal?.({ workspaceId }).then(
      (honoured) => {
        if (!honoured && cancel === 'cancelling') {
          cancelled = false
          cancel = null
          cancelRunning = null
          publish()
        }
      },
      () => undefined
    )
  }
  const timeout = setTimeout(() => {
    // Stop waiting: release the guard so Try again works; this run's late results are ignored
    // except a late success, which still lands as a notice (the workspace really is here).
    timedOut = true
    releaseMoveRun(run)
    setCloudMoveState({
      stage: 'failed',
      workspaceId,
      name,
      step,
      timedOut: true,
      localWorktreeId,
      archiveAfter,
      minimized: isMinimized()
    })
  }, MOVE_TIMEOUT_MS)
  const live = (): boolean => !timedOut && getCloudMoveState().stage === 'running'
  const dispose = api.onTransferProgress((event) => {
    const next = event.workspaceId === workspaceId ? STEP_OF_PHASE[event.phase] : undefined
    if (!next) {
      return
    }
    step = next
    bytes = event.bytes ?? bytes
    totalBytes = event.totalBytes ?? totalBytes
    if (event.phase === 'importing') {
      closeCancel()
    }
    if (step !== 'waking') {
      // Packing captures the files: from here, changes made in the cloud workspace aren't included.
      setCloudWorkspacePending(workspaceId, 'move')
    }
    publish()
  })
  try {
    publish()
    let prepared = await api.prepareTransferToLocal({ workspaceId })
    throwIfCancelled()
    if (!prepared.ok && (prepared.code === 'asleep' || prepared.code === 'archived')) {
      step = 'waking'
      skipped = []
      wokeIt = true
      publish()
      if (prepared.code === 'archived') {
        // Same disk back from the archive snapshot; only a running sandbox can pack it.
        const unarchived = await api.unarchive(cloudWorkspaceTarget(workspaceId))
        if (!unarchived.ok) {
          throw new Error(unarchived.userMessage ?? unarchived.message)
        }
        archiveAfter = true
        unarchivedIt = true
      }
      await window.api.ephemeralVm.resumeWorkspace({ workspaceId })
      throwIfCancelled()
      step = 'packing'
      setCloudWorkspacePending(workspaceId, 'move')
      publish()
      prepared = await api.prepareTransferToLocal({ workspaceId })
    }
    if (!prepared.ok && prepared.code === 'cancelled') {
      throw new MoveCancelled()
    }
    if (!prepared.ok) {
      throw new Error(prepared.message)
    }
    // A Cancel that raced the end of the download: the branch is already here, so the move goes on.
    cancelled = false
    cancel = null
    cancelRunning = null
    const { transferId, repoId, branch, baseBranch } = prepared.value
    step = 'creating'
    publish()
    const { worktree } = await useAppStore
      .getState()
      .createWorktree(
        repoId,
        branch,
        baseBranch ?? undefined,
        'inherit',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        branch,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { branchIntent: 'open-existing-v2' }
      )
    localWorktreeId = worktree.id
    retry = { prepared: prepared.value, worktreePath: worktree.path }
    step = 'applying'
    publish()
    const finished = await api.finishTransferToLocal({ transferId, worktreePath: worktree.path })
    if (!finished.ok) {
      throw new Error(finished.message)
    }
    if (timedOut) {
      noteCloudWorkspaceMoved(workspaceId, Date.now(), worktree.id)
      toast.success(
        translate('orcaCloudMove.notice.lateDone', '{{name}} finished moving to this computer', {
          name
        }),
        {
          duration: 12_000,
          action: {
            label: translate('orcaCloudMove.done.open', 'Open workspace'),
            onClick: () => activateAndRevealWorktree(worktree.id)
          }
        }
      )
      return
    }
    noteCloudWorkspaceMoved(workspaceId, Date.now(), worktree.id)
    // Never archive while something is left to apply: the cloud copy is the other place it lives.
    const archiveNow = archiveAfter && !finished.value.leftoverPatchDir
    setCloudMoveState({
      stage: 'done',
      workspaceId,
      name,
      localWorktreeId: worktree.id,
      prepared: prepared.value,
      finished: finished.value,
      elapsedMs: Date.now() - startedAt,
      archivedAfter: archiveNow,
      // The result shows itself (it never takes focus or switches workspace); Open goes there.
      minimized: false
    })
    releaseMoveHold(workspaceId)
    if (archiveNow) {
      options.onArchive?.(workspaceId, name)
    }
  } catch (error) {
    if (error instanceof MoveCancelled || (cancelled && !timedOut)) {
      // Main already removed what the pack and download left here. A workspace this move
      // unarchived is archived again, one it woke goes back to sleep: as it was.
      if (unarchivedIt) {
        options.onArchive?.(workspaceId, name)
      } else if (wokeIt) {
        void suspendEphemeralVmWorkspace(workspaceId)
      }
      if (live()) {
        setCloudMoveState({ stage: 'closed' })
      }
      return
    }
    // Details go to the log, not the card (error tone: plain words, nothing lost, one action).
    console.error('[orca-cloud] move to this computer failed', error)
    if (live()) {
      setCloudMoveState({
        stage: 'failed',
        workspaceId,
        name,
        step,
        timedOut: false,
        localWorktreeId,
        retry,
        archiveAfter,
        minimized: false
      })
    }
  } finally {
    clearTimeout(timeout)
    releaseMoveRun(run)
    releaseMoveHold(workspaceId)
    cancelRunning = null
    dispose()
  }
}
