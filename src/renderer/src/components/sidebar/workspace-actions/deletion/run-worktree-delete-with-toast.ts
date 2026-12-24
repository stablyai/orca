import { toast } from 'sonner'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { translate } from '@/i18n/i18n'
import {
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost
} from '@/lib/workspace/ownership/worktree-operation-route'
import type { WorktreeRemovalTarget } from '../../../../../../shared/worktree/removal/removal'
import type { WorktreeDeleteWithToastOptions } from './worktree-delete-request'
import { getDeleteStateForWorktreeHost } from './worktree-delete-state-host-match'
import { blockRemovalForUnsavedFiles } from './removal-unsaved-files'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { openWslOfflineWorkspaceForget } from './wsl-offline-workspace-forget'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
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

  const removeOptions = {
    ...(options.suppressPreservedBranchToast ? { suppressPreservedBranchToast: true } : {}),
    ...(options.snapshotPruneBatchId ? { snapshotPruneBatchId: options.snapshotPruneBatchId } : {}),
    ...(options.confirmedDiscards ? { confirmedDiscards: options.confirmedDiscards } : {}),
    ...(options.assertBeforeDispatch ? { assertBeforeDispatch: options.assertBeforeDispatch } : {})
  }
  const openOfflineForget = (distro: string | undefined): void => {
    const current = useAppStore.getState()
    const row = getWorktreeOnHostFromState(current, worktreeId, target.executionHostId ?? undefined)
    if (row && distro) {
      openWslOfflineWorkspaceForget(current, row, distro)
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
    // Lazy: the failure toast chunk loads only when a delete actually fails.
    return loadChunkWithRetry(() => import('./delete-worktree-failure-toast'), {
      reloadKey: 'delete-worktree-failure-toast',
      canRecover: () => false
    }).then(
      ({ showDeleteWorktreeFailureToast }) => {
        showDeleteWorktreeFailureToast({
          error: shownError,
          canForceDelete: state?.canForceDelete ?? false,
          canWaiveArchiveHook: state?.canWaiveArchiveHook === true,
          forceDeleteReason: state?.forceDeleteReason ?? null,
          lockReason: state?.lockReason ?? null,
          hasKnownChanges,
          onViewChanges: () => viewWorktreeDiff(worktreeId, target.executionHostId),
          onAlwaysForceDelete: () =>
            useAppStore.getState().updateSettingsOrThrow({ alwaysForceDeleteWorktrees: true }),
          // Waive archive-hook failure only after explicit refusal review; force alone does not imply consent.
          onDeleteAnyway: () =>
            retryFromToast({ force: options.force === true, allowFailedArchiveHook: true }),
          // The explicit Force Delete retry may waive an unverified PTY-stop proof.
          onForceDelete: () =>
            retryFromToast({
              force: true,
              allowUnverifiedPtyStop: true,
              failedTitle: translate(
                'auto.components.sidebar.delete.worktree.flow.4f3876c0f5',
                'Force delete failed'
              ),
              withViewAction: true
            }),
          worktreeId,
          executionHostId: target.executionHostId,
          dismissWhenRowRemoved: true,
          worktreeName,
          nestedRemovalTarget: route ? target : undefined,
          onNestedDeleted: () => options.onForceDeleted?.(target),
          ...(offlineDistro && removableHere
            ? { onRemoveFromOrca: () => openOfflineForget(offlineDistro) }
            : {})
        })
      },
      (importError: unknown) => {
        console.error('Failed to load delete-worktree failure toast:', importError)
        const fallbackAction = state?.canWaiveArchiveHook
          ? {
              label: translate(
                'auto.components.sidebar.delete.worktree.failure.archive.waiver',
                'Delete Anyway'
              ),
              onClick: () =>
                retryFromToast({ force: options.force === true, allowFailedArchiveHook: true })
            }
          : state?.canForceDelete
            ? {
                label: translate(
                  'auto.components.sidebar.delete.worktree.flow.2b20ce87b3',
                  'Force Delete'
                ),
                onClick: () =>
                  retryFromToast({
                    force: true,
                    allowUnverifiedPtyStop: true,
                    failedTitle: translate(
                      'auto.components.sidebar.delete.worktree.flow.4f3876c0f5',
                      'Force delete failed'
                    ),
                    withViewAction: true
                  })
              }
            : hasKnownChanges
              ? {
                  label: translate(
                    'auto.components.sidebar.delete.worktree.flow.7488ed8711',
                    'View'
                  ),
                  onClick: () => viewWorktreeDiff(worktreeId, target.executionHostId)
                }
              : undefined
        toast.error(
          translate(
            'auto.components.sidebar.delete.worktree.flow.ae57cbf6e4',
            'Failed to delete workspace'
          ),
          { description: shownError, ...(fallbackAction ? { action: fallbackAction } : {}) }
        )
      }
    )
  }

  // Recapture focus and report completion for caller bookkeeping regardless of the waiver chosen.
  const retryFromToast = (retry: {
    force: boolean
    allowUnverifiedPtyStop?: boolean
    allowFailedArchiveHook?: boolean
    failedTitle?: string
    withViewAction?: boolean
  }): void => {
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
      toast.error(
        retry.failedTitle ??
          translate(
            'auto.components.sidebar.delete.worktree.flow.ae57cbf6e4',
            'Failed to delete workspace'
          ),
        { description, ...viewAction }
      )
    }
    // Why: edits made since the first attempt would close unlisted; refuse until saved or closed.
    if (blockRemovalForUnsavedFiles(useAppStore.getState, [deleteTarget], worktreeName)) {
      return
    }
    const retryRemoval = useAppStore.getState().removeWorktree(target, retry.force, {
      ...(retry.allowUnverifiedPtyStop ? { allowUnverifiedPtyStop: true } : {}),
      ...(retry.allowFailedArchiveHook ? { allowFailedArchiveHook: true } : {}),
      ...(options.assertBeforeDispatch
        ? { assertBeforeDispatch: options.assertBeforeDispatch }
        : {})
    })
    leaveActiveWorktreeBeingDeleted([deleteTarget])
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
      .catch((err: unknown) => failed(err instanceof Error ? err.message : String(err)))
  }

  const removal =
    Object.keys(removeOptions).length > 0
      ? removeWorktree(target, options.force === true, removeOptions)
      : removeWorktree(target, options.force === true)
  return removal
    .then((result) => {
      if (result.ok) {
        if (result.replacementCheckoutAtPath) {
          return false
        }
        if (result.preservedBranch) {
          options.onPreservedBranch?.({
            worktreeId,
            branchName: result.preservedBranch.branchName,
            expectedHead: result.preservedBranch.head,
            ...(result.preservedBranch.hostId ? { hostId: result.preservedBranch.hostId } : {}),
            ...(result.preservedBranch.runtimeEnvironmentId
              ? { runtimeEnvironmentId: result.preservedBranch.runtimeEnvironmentId }
              : {})
          })
        }
        return true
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
        translate(
          'auto.components.sidebar.delete.worktree.flow.ae57cbf6e4',
          'Failed to delete workspace'
        ),
        { description: err instanceof Error ? err.message : String(err) }
      )
      return false
    })
}
