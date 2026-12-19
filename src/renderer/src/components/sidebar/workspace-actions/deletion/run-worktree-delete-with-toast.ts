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
import {
  consentToStop,
  type WorkspaceProcessIdentity
} from '../../../../../../shared/worktree/removal/workspace-processes-refusal'
import type { WorktreeDeleteWithToastOptions } from './worktree-delete-request'
import { getDeleteStateForWorktreeHost } from './worktree-delete-state-host-match'
import { blockRemovalForUnsavedFiles } from './removal-unsaved-files'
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

  const removeOptions = {
    // This flow can show the refusal, so it asks the host to check before deleting anything.
    checkWorkspaceProcesses: true,
    ...(options.suppressPreservedBranchToast ? { suppressPreservedBranchToast: true } : {}),
    ...(options.snapshotPruneBatchId ? { snapshotPruneBatchId: options.snapshotPruneBatchId } : {}),
    ...(options.confirmedDiscards ? { confirmedDiscards: options.confirmedDiscards } : {}),
    ...(options.assertBeforeDispatch ? { assertBeforeDispatch: options.assertBeforeDispatch } : {})
  }
  // Later toasts in this chain keep the user's earlier choices instead of undoing them.
  let lastForce = options.force === true
  let checksWorkspaceProcesses = true
  let waivesFailedArchiveHook = false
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
    // Lazy: the failure toast chunk loads only when a delete actually fails.
    return loadChunkWithRetry(() => import('./delete-worktree-failure-toast'), {
      reloadKey: 'delete-worktree-failure-toast',
      canRecover: () => false
    }).then(
      ({ showDeleteWorktreeFailureToast }) => {
        showDeleteWorktreeFailureToast({
          error,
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
          workspaceProcesses: state?.workspaceProcesses,
          workspaceProcessesNested: state?.workspaceProcessesNested,
          // Consent names the listed, proven processes only; anything else is refused again.
          onStopProcessesAndDelete: () =>
            retryFromToast({
              force: lastForce,
              stopWorkspaceProcesses: consentToStop(state?.workspaceProcesses ?? [])
            }),
          onIgnoreProcessesAndDelete: () =>
            retryFromToast({ force: lastForce, checkWorkspaceProcesses: false }),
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
          worktreeName,
          nestedRemovalTarget: route ? target : undefined,
          onNestedDeleted: () => options.onForceDeleted?.(target)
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
          { description: error, ...(fallbackAction ? { action: fallbackAction } : {}) }
        )
      }
    )
  }

  // Recapture focus and report completion for caller bookkeeping regardless of the waiver chosen.
  const retryFromToast = (retry: {
    force: boolean
    allowUnverifiedPtyStop?: boolean
    allowFailedArchiveHook?: boolean
    checkWorkspaceProcesses?: boolean
    stopWorkspaceProcesses?: WorkspaceProcessIdentity[]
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
      const retryState = getDeleteStateForWorktreeHost(
        deleteTarget,
        useAppStore.getState().deleteStateByWorktreeId
      )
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
    // Text the user already confirmed discarding, unchanged since, does not block the retry.
    if (
      blockRemovalForUnsavedFiles(
        useAppStore.getState,
        [deleteTarget],
        worktreeName,
        options.confirmedDiscards
      )
    ) {
      return
    }
    lastForce = retry.force
    checksWorkspaceProcesses &&= retry.checkWorkspaceProcesses !== false
    waivesFailedArchiveHook ||= retry.allowFailedArchiveHook === true
    const retryRemoval = useAppStore.getState().removeWorktree(target, retry.force, {
      // The retry carries the discard the user confirmed, for text unchanged since.
      ...(options.confirmedDiscards ? { confirmedDiscards: options.confirmedDiscards } : {}),
      ...(retry.allowUnverifiedPtyStop ? { allowUnverifiedPtyStop: true } : {}),
      ...(waivesFailedArchiveHook ? { allowFailedArchiveHook: true } : {}),
      ...(checksWorkspaceProcesses ? { checkWorkspaceProcesses: true } : {}),
      ...(retry.stopWorkspaceProcesses?.length
        ? { stopWorkspaceProcesses: retry.stopWorkspaceProcesses }
        : {}),
      ...(options.assertBeforeDispatch
        ? { assertBeforeDispatch: options.assertBeforeDispatch }
        : {})
    })
    leaveActiveWorktreeBeingDeleted([deleteTarget])
    retryRemoval
      .then((result) => {
        if (!result.ok) {
          failed(result.error)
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
      // Settle only after the failure toast shows, as callers report completion on resolve.
      return showFailureToast(
        result.error,
        getDeleteStateForWorktreeHost(deleteTarget, useAppStore.getState().deleteStateByWorktreeId)
      ).then(() => false)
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
