import { toast } from 'sonner'
import { uncodedFailureToastText, readIpcErrorDetailOrName } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { translate } from '@/i18n/i18n'
import {
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost
} from '@/lib/workspace/ownership/worktree-operation-route'
import type { Worktree } from '#shared/worktree/types'
import type { WorktreeRemovalTarget } from '#shared/worktree/removal/removal'
import {
  isSameWorktreeCopy,
  toWorktreeDeleteIdentities,
  type WorktreeDeleteWithToastOptions
} from './worktree-delete-request'
import { showLazyDeleteWorktreeFailureToast } from './load-delete-worktree-failure-toast'
import { showWorkspaceListChangedToast } from '../../worktree-list/listing/stale-workspace-list-toast'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import { blockRemovalForUnsavedFilesInAnyWindow } from './removal-unsaved-files'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { openWslOfflineWorkspaceForget } from './wsl-offline-workspace-forget'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'

function viewWorktreeDiff(
  worktreeId: string,
  executionHostId: WorktreeRemovalTarget['executionHostId']
): void {
  // Open Source Control without reseeding a shell in the workspace being deleted.
  activateAndRevealWorktree(worktreeId, {
    providesInitialSurface: true,
    ...(executionHostId ? { executionHostId } : {})
  })
  const state = useAppStore.getState()
  state.setRightSidebarTab('source-control')
  state.setRightSidebarOpen(true)
}

// The failure's buttons open the delete dialog, so the user sees the files as they are now.
function askDeleteAgainUnlessReplaced({
  currentRow,
  refusedRow,
  checkoutId,
  deleteWithoutRow,
  onDeleted
}: {
  currentRow: () => Worktree | undefined
  refusedRow: Worktree | undefined
  checkoutId: WorktreeRemovalTarget['checkoutId']
  deleteWithoutRow: () => void
  onDeleted: WorktreeDeleteWithToastOptions['onForceDeleted']
}): (skip: boolean) => void {
  // The script itself may have re-added the worktree; one that appears after its failure is refused.
  const failedRow = currentRow() ?? refusedRow
  return (skip) => {
    const row = currentRow()
    if (!row && skip) {
      // Without a row there is no dialog to open, so nothing here confirms losing changed files.
      deleteWithoutRow()
      return
    }
    if (!row || !isSameWorktreeCopy(row, failedRow)) {
      showWorkspaceListChangedToast()
      return
    }
    const confirmed = toWorktreeDeleteIdentities([
      { ...row, checkoutId: failedRow?.checkoutId ?? checkoutId ?? undefined }
    ])
    void import('./delete-worktree-flow').then(({ runWorktreeBatchDelete }) =>
      runWorktreeBatchDelete(confirmed, {
        forceConfirm: true,
        skipArchive: skip,
        // Waives the script only: the host still refuses changed files and offers Force Delete.
        ...(skip ? { forceOnConfirm: false } : {}),
        onDeleted: (deleted) => deleted.forEach((entry) => onDeleted?.(entry))
      })
    )
  }
}

export function runWorktreeDeleteWithToast(
  target: WorktreeRemovalTarget,
  worktreeName: string,
  options: WorktreeDeleteWithToastOptions = {}
): Promise<boolean> {
  const worktreeId = target.id
  const deleteTarget = { id: worktreeId, hostId: target.executionHostId ?? undefined }
  const removeWorktree = useAppStore.getState().removeWorktree
  const deleteState = () =>
    getDeleteStateForWorktreeHost(deleteTarget, useAppStore.getState().deleteStateByWorktreeId)

  // Once chosen, a later Force Delete must not run the failed script again.
  let skipArchive = options.skipArchive === true
  const removeOptions = {
    ...(skipArchive ? { skipArchive: true } : {}),
    ...(options.suppressPreservedBranchToast ? { suppressPreservedBranchToast: true } : {}),
    ...(options.snapshotPruneBatchId ? { snapshotPruneBatchId: options.snapshotPruneBatchId } : {}),
    ...(options.confirmedDiscards ? { confirmedDiscards: options.confirmedDiscards } : {}),
    ...(options.assertBeforeDispatch ? { assertBeforeDispatch: options.assertBeforeDispatch } : {})
  }
  const currentRow = (): Worktree | undefined =>
    getWorktreeOnHostFromState(
      useAppStore.getState(),
      worktreeId,
      target.executionHostId ?? undefined
    )
  const refusedRow = currentRow()
  // A toast can outlive its workspace; its buttons must never act on a replacement at the same path.
  const refuseReplacedWorkspace = (): boolean => {
    if (isSameWorktreeCopy(currentRow(), refusedRow)) {
      return false
    }
    showWorkspaceListChangedToast()
    return true
  }
  const openOfflineForget = (distro: string): void => {
    const row = currentRow()
    if (row && !refuseReplacedWorkspace()) {
      openWslOfflineWorkspaceForget(useAppStore.getState(), row, distro)
    }
  }
  const showFailureToast = (
    error: string,
    state: ReturnType<typeof getDeleteStateForWorktreeHost>
  ): Promise<void> => {
    const currentState = useAppStore.getState()
    const route = target.executionHostId
      ? resolveWorktreeOperationRouteForHost(currentState, worktreeId, target.executionHostId)
      : resolveWorktreeOperationRoute(currentState, worktreeId)
    const hasKnownChanges =
      (useAppStore.getState().gitStatusByWorktree[worktreeId]?.length ?? 0) > 0
    // Only this computer's own rows can be forgotten here; paired clients have no forget on their host.
    const removableHere =
      !isPairedWebClientWindow() &&
      (!target.executionHostId || target.executionHostId === LOCAL_EXECUTION_HOST_ID)
    const offlineDistro = state?.wslOfflineDistro
    // Without the button, point at the host computer that can remove it.
    const shownError =
      offlineDistro && !removableHere
        ? translate(
            'wslMove.offline.hostRefusal',
            "Orca on the host computer can't open this workspace while {{distro}} is offline there. Remove it from Orca on that computer.",
            { distro: offlineDistro }
          )
        : error
    const ask = state?.canWaiveArchiveHook
      ? askDeleteAgainUnlessReplaced({
          currentRow,
          refusedRow,
          checkoutId: target.checkoutId,
          deleteWithoutRow: () => void retryFromToast({ force: false, skipArchive: true }),
          onDeleted: options.onForceDeleted
        })
      : undefined
    return showLazyDeleteWorktreeFailureToast({
      error: shownError,
      canForceDelete: state?.canForceDelete ?? false,
      canWaiveArchiveHook: state?.canWaiveArchiveHook === true,
      forceDeleteReason: state?.forceDeleteReason ?? null,
      lockReason: state?.lockReason ?? null,
      hasKnownChanges,
      onViewChanges: () => viewWorktreeDiff(worktreeId, target.executionHostId),
      onAlwaysForceDelete: () =>
        useAppStore.getState().updateSettingsOrThrow({ alwaysForceDeleteWorktrees: true }),
      onDeleteAnyway: () => ask?.(true),
      onRunScriptAgain: () => ask?.(false),
      // The explicit Force Delete retry may waive an unverified PTY-stop proof.
      onForceDelete: () => {
        void retryFromToast({
          force: true,
          allowUnverifiedPtyStop: true,
          failedTitle: translate(
            'auto.components.sidebar.delete.worktree.flow.4f3876c0f5',
            'Force delete failed'
          ),
          withViewAction: true
        })
      },
      worktreeId,
      executionHostId: target.executionHostId,
      dismissWhenRowRemoved: true,
      instanceId: refusedRow?.instanceId,
      worktreeName,
      nestedRemovalTarget: route ? target : undefined,
      onNestedDeleted: () => options.onForceDeleted?.(target),
      ...(offlineDistro && removableHere
        ? { onRemoveFromOrca: () => openOfflineForget(offlineDistro) }
        : {})
    })
  }

  // Recapture focus and report completion for caller bookkeeping regardless of the waiver chosen.
  const retryFromToast = async (retry: {
    force: boolean
    allowUnverifiedPtyStop?: boolean
    skipArchive?: boolean
    failedTitle?: string
    withViewAction?: boolean
  }): Promise<void> => {
    skipArchive ||= retry.skipArchive === true
    if (refuseReplacedWorkspace()) {
      return
    }
    const viewAction = retry.withViewAction
      ? {
          action: {
            label: translate('auto.components.sidebar.delete.worktree.flow.7488ed8711', 'View'),
            onClick: () => viewWorktreeDiff(worktreeId, target.executionHostId)
          }
        }
      : {}
    // Retries may fail at a different gate; show its actionable toast so another refusal is not a dead end.
    const failed = (description: string): void => {
      const retryState = deleteState()
      if (retryState?.canForceDelete === true || retryState?.canWaiveArchiveHook === true) {
        void showFailureToast(description, retryState)
        return
      }
      const [title, words] = uncodedFailureToastText(
        retry.failedTitle ??
          translate(
            'auto.components.sidebar.delete.worktree.flow.ae57cbf6e4',
            'Failed to delete workspace'
          ),
        description,
        worktreeName
      )
      toast.error(title, { ...words, ...viewAction })
    }
    // Why: edits made since the first attempt would close unlisted; refuse until saved or closed.
    if (
      await blockRemovalForUnsavedFilesInAnyWindow(
        useAppStore.getState,
        [deleteTarget],
        worktreeName
      )
    ) {
      return
    }
    // The lookup above can outlast the workspace it checked.
    if (refuseReplacedWorkspace()) {
      return
    }
    const retryRemoval = useAppStore.getState().removeWorktree(target, retry.force, {
      ...(retry.allowUnverifiedPtyStop ? { allowUnverifiedPtyStop: true } : {}),
      ...(skipArchive ? { skipArchive: true } : {}),
      ...(options.assertBeforeDispatch
        ? { assertBeforeDispatch: options.assertBeforeDispatch }
        : {})
    })
    leaveActiveWorktreeBeingDeleted([currentRow() ?? deleteTarget])
    retryRemoval
      .then((result) => {
        if (!result.ok) {
          if (!result.superseded || !deleteState()) {
            failed(result.error)
          }
          return
        }
        if (result.replacementCheckoutAtPath) {
          return
        }
        // Notify the caller so batch and Space-panel bookkeeping removes the deleted workspace.
        options.onForceDeleted?.(target)
      })
      .catch((err: unknown) => failed(readIpcErrorDetailOrName(err)))
  }

  const removal =
    Object.keys(removeOptions).length > 0
      ? removeWorktree(target, options.force === true, removeOptions)
      : removeWorktree(target, options.force === true)
  return removal
    .then((result) => {
      if (result.ok) {
        if (result.preservedBranch) {
          options.onPreservedBranch?.(result.preservedBranch.cleanup)
        }
        return !result.replacementCheckoutAtPath
      }
      const state = deleteState()
      if (result.superseded) {
        if (state) {
          return false
        }
        // A confirmation can clear the mark. Use the plain error fallback without guessing retry actions.
        throw new Error(result.error)
      }
      // Settle only after the failure toast shows, as callers report completion on resolve.
      return showFailureToast(result.error, state).then(() => false)
    })
    .catch((err: unknown) => {
      toast.error(
        ...uncodedFailureToastText(
          translate(
            'auto.components.sidebar.delete.worktree.flow.ae57cbf6e4',
            'Failed to delete workspace'
          ),
          readIpcErrorDetailOrName(err),
          worktreeName
        )
      )
      return false
    })
}
