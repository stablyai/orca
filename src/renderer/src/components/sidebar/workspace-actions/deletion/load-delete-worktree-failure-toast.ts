import { toast } from 'sonner'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import type { DeleteWorktreeFailureToastOptions } from './delete-worktree-failure-toast'
import {
  DELETE_WORKTREE_FAILURE_TOAST_MS,
  getDeleteWorktreeToastCopy,
  replaceDeleteWorktreeFailureToast
} from './delete-worktree-toast'

function plainToastAction(
  options: DeleteWorktreeFailureToastOptions
): { label: string; onClick: () => void } | undefined {
  if (options.canWaiveArchiveHook) {
    return {
      label: translate(
        'auto.components.sidebar.delete.worktree.failure.archive.waiver',
        'Delete Anyway'
      ),
      onClick: options.onDeleteAnyway
    }
  }
  if (options.canForceDelete) {
    return {
      label: translate('auto.components.sidebar.delete.worktree.flow.2b20ce87b3', 'Force Delete'),
      onClick: options.onForceDelete
    }
  }
  return options.hasKnownChanges
    ? {
        label: translate('auto.components.sidebar.delete.worktree.flow.7488ed8711', 'View'),
        onClick: options.onViewChanges
      }
    : undefined
}

/** Same warning as the full toast, for when its chunk cannot load. */
function showPlainDeleteWorktreeFailureToast(options: DeleteWorktreeFailureToastOptions): void {
  const copy = getDeleteWorktreeToastCopy(
    options.worktreeName,
    options.forceDeleteReason,
    options.error,
    options.lockReason ?? null
  )
  const showToast = copy.isDestructive ? toast.error : toast.info
  showToast(copy.title, {
    id: replaceDeleteWorktreeFailureToast({
      id: options.worktreeId,
      executionHostId: options.executionHostId ?? null
    }),
    description: copy.description,
    action: plainToastAction(options),
    duration:
      options.staysOpen || options.canForceDelete || options.canWaiveArchiveHook
        ? Infinity
        : DELETE_WORKTREE_FAILURE_TOAST_MS
  })
}

/** Lazy: the failure toast chunk loads only when a delete actually fails. */
export async function showLazyDeleteWorktreeFailureToast(
  options: DeleteWorktreeFailureToastOptions
): Promise<void> {
  await loadChunkWithRetry(() => import('./delete-worktree-failure-toast'), {
    reloadKey: 'delete-worktree-failure-toast',
    canRecover: () => false
  }).then(
    (toastModule) => toastModule.showDeleteWorktreeFailureToast(options),
    (error: unknown) => {
      console.error('Failed to load delete-worktree failure toast:', error)
      showPlainDeleteWorktreeFailureToast(options)
    }
  )
}
