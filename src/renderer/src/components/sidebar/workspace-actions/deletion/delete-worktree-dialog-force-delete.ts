import { useAppStore } from '@/store'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { uncodedFailureToastText } from '@/runtime/errors/ipc-error'
import type { Worktree } from '#shared/worktree/types'
import { toWorktreeRemovalTarget } from '@/lib/workspace/ownership/worktree-operation-route'
import type { WorktreeRemovalTarget } from '#shared/worktree/removal/removal'
import { errorMessage } from '#shared/errors/error-message'
import type { RemoveWorktreeOptions } from '@/store/slices/worktrees/teardown/worktree-removal-options'
import type { WorktreeRemovalOutcome } from '@/store/slices/worktrees/teardown/renderer-remove-worktree-result'
import { showWorkspaceListChangedToast } from '../../worktree-list/listing/stale-workspace-list-toast'
import type { ConfirmedUnsavedDiscards } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'
import { isSupersededRemovalSuppressed } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'

export function runDialogForceDelete(args: {
  worktreeId: string
  currentWorktrees: readonly Worktree[]
  removeWorktree: (
    target: WorktreeRemovalTarget,
    force?: boolean,
    options?: RemoveWorktreeOptions
  ) => Promise<WorktreeRemovalOutcome>
  closeModal: () => void
  onDeleted: ((deleted: WorktreeRemovalTarget[]) => void) | null | undefined
  confirmedDiscards: ConfirmedUnsavedDiscards
}): void {
  const { worktreeId, currentWorktrees, removeWorktree, closeModal, onDeleted } = args
  // Use the confirmed row’s host so same-path checkouts on other hosts cannot be force-deleted.
  const forceTarget = currentWorktrees.find((entry) => entry.id === worktreeId)
  if (!forceTarget) {
    // Stale confirmations must explain changed targets and close rather than leave a silent destructive button.
    showWorkspaceListChangedToast()
    closeModal()
    return
  }
  // Explicit Force Delete may waive PTY-stop proof, unlike ordinary confirmed deletion.
  const removalTarget = toWorktreeRemovalTarget(useAppStore.getState(), forceTarget)
  const deletePromise = removeWorktree(removalTarget, true, {
    allowUnverifiedPtyStop: true,
    confirmedDiscards: args.confirmedDiscards
  })
  leaveActiveWorktreeBeingDeleted([forceTarget])
  closeModal()
  deletePromise
    .then((result) => {
      if (!result.ok) {
        // A superseded refusal belongs to an earlier attempt; a newer attempt owns the row's status.
        if (
          isSupersededRemovalSuppressed(
            result,
            forceTarget,
            useAppStore.getState().deleteStateByWorktreeId
          )
        ) {
          return
        }
        toast.error(
          ...uncodedFailureToastText(
            translate(
              'auto.components.sidebar.DeleteWorktreeDialog.42e610d6cf',
              'Force delete failed'
            ),
            result.error
          )
        )
        return
      }
      if (result.replacementCheckoutAtPath) {
        return
      }
      onDeleted?.([removalTarget])
    })
    .catch((err: unknown) => {
      toast.error(
        translate(
          'auto.components.sidebar.DeleteWorktreeDialog.4f6750ca7b',
          'Failed to delete workspace'
        ),
        {
          description: errorMessage(err)
        }
      )
    })
}
