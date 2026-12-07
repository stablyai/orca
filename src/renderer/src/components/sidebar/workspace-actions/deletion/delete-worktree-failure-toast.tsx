// @protected-copy
import React from 'react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '../../../ui/button'
import { getDeleteWorktreeToastCopy } from './delete-worktree-toast'
import { useTranslate } from '@/i18n/use-translate'
import { WorktreeForceDeleteButton } from './WorktreeForceDeleteButton'
import { isNestedWorktreeRemovalError } from '../../../../../../shared/worktree/removal/nested-removal'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type {
  NestedWorkspaceProcessesRefusal,
  WorkspaceProcess
} from '../../../../../../shared/worktree/removal/workspace-processes-refusal'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  isLockedWorktreeRemovalError,
  isStructuredSessionForceDeleteReason,
  SUBMODULE_DIRTY_REMOVAL_DETAIL,
  type WorktreeForceDeleteReason,
  type WorktreeRemovalTarget
} from '../../../../../../shared/worktree/removal/removal'

const LazyDeleteNestedWorktreesDialog = lazyWithRetry(
  () =>
    import('./DeleteNestedWorktreesDialog').then((module) => ({
      default: module.DeleteNestedWorktreesDialog
    })),
  { reloadKey: 'delete-nested-worktrees-dialog' }
)

type DeleteWorktreeFailureToastOptions = {
  error: string
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
  lockReason?: string | null
  hasKnownChanges?: boolean
  /** The archive hook refused this removal, so the user may waive it (#19334). */
  canWaiveArchiveHook?: boolean
  onViewChanges: () => void
  onForceDelete: () => void
  onAlwaysForceDelete?: () => Promise<void>
  onDeleteAnyway: () => void
  /** Processes outside Orca's terminals the host refused over. */
  workspaceProcesses?: readonly WorkspaceProcess[]
  workspaceProcessesNested?: NestedWorkspaceProcessesRefusal
  /** Retries after the user agreed to stop exactly those processes. */
  onStopProcessesAndDelete?: () => void
  /** Retries without the check, as deletes behaved before it existed. */
  onIgnoreProcessesAndDelete?: () => void
  worktreeId: string
  executionHostId?: ExecutionHostId | null
  worktreeName: string
  nestedRemovalTarget?: WorktreeRemovalTarget
  onNestedDeleted?: () => void
}

// Qualify toast IDs by host because worktree IDs may repeat across machines.
function deleteWorktreeFailureToastId(target: WorktreeRemovalTarget): string {
  return `delete-worktree-failure:${composeWorktreeHostIdentity(target.executionHostId ?? undefined, target.id)}`
}

/** A workspace deleted from another surface must not keep a toast offering to delete it. */
export function dismissDeleteWorktreeFailureToast(target: WorktreeRemovalTarget): void {
  toast.dismiss(deleteWorktreeFailureToastId(target))
}

function DeleteWorktreeFailureToastBody({
  description,
  canForceDelete,
  canWaiveArchiveHook,
  canStopProcesses,
  showViewChanges,
  onViewChanges,
  onForceDelete,
  onAlwaysForceDelete,
  onDeleteAnyway,
  onStopProcessesAndDelete,
  onIgnoreProcessesAndDelete,
  toastId,
  nestedRemovalTarget,
  worktreeName,
  onNestedDeleted
}: {
  description?: string
  canForceDelete: boolean
  canWaiveArchiveHook: boolean
  canStopProcesses: boolean
  showViewChanges: boolean
  onViewChanges: () => void
  onForceDelete: () => void
  onAlwaysForceDelete?: () => Promise<void>
  onDeleteAnyway: () => void
  onStopProcessesAndDelete?: () => void
  onIgnoreProcessesAndDelete?: () => void
  toastId: string
  nestedRemovalTarget?: WorktreeRemovalTarget
  worktreeName: string
  onNestedDeleted?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const viewChanges = (): void => {
    toast.dismiss(toastId)
    onViewChanges()
  }
  const deleteAnyway = (): void => {
    toast.dismiss(toastId)
    onDeleteAnyway()
  }
  const stopProcessesAndDelete = (): void => {
    toast.dismiss(toastId)
    onStopProcessesAndDelete?.()
  }
  const ignoreProcessesAndDelete = (): void => {
    toast.dismiss(toastId)
    onIgnoreProcessesAndDelete?.()
  }

  return (
    <div className="flex w-full flex-col gap-3">
      {description ? (
        <p className="text-sm leading-5 text-popover-foreground/80">{description}</p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {showViewChanges ? (
          <Button type="button" variant="outline" size="sm" onClick={viewChanges}>
            {t('auto.components.sidebar.delete.worktree.flow.7488ed8711', 'View')}
          </Button>
        ) : null}
        {nestedRemovalTarget ? (
          <React.Suspense fallback={null}>
            <LazyDeleteNestedWorktreesDialog
              target={nestedRemovalTarget}
              worktreeName={worktreeName}
              onDeleted={onNestedDeleted}
              dismissToast={() => toast.dismiss(toastId)}
            />
          </React.Suspense>
        ) : null}
        {canForceDelete ? (
          <WorktreeForceDeleteButton
            toastId={toastId}
            onForceDelete={onForceDelete}
            onAlwaysForceDelete={onAlwaysForceDelete}
          />
        ) : null}
        {canWaiveArchiveHook ? (
          <Button type="button" variant="destructive" size="sm" onClick={deleteAnyway}>
            {t('auto.components.sidebar.delete.worktree.failure.archive.waiver', 'Delete Anyway')}
          </Button>
        ) : null}
        {canStopProcesses ? (
          <>
            <Button type="button" variant="outline" size="sm" onClick={ignoreProcessesAndDelete}>
              {t(
                'auto.components.sidebar.delete.worktree.failure.workspaceProcesses.ignore',
                'Delete Anyway'
              )}
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={stopProcessesAndDelete}>
              {t(
                'auto.components.sidebar.delete.worktree.failure.workspaceProcesses.stop',
                'Stop Processes and Delete'
              )}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  )
}

export function showDeleteWorktreeFailureToast({
  error,
  canForceDelete,
  forceDeleteReason,
  lockReason,
  hasKnownChanges,
  canWaiveArchiveHook,
  onViewChanges,
  onForceDelete,
  onAlwaysForceDelete,
  onDeleteAnyway,
  workspaceProcesses,
  workspaceProcessesNested,
  onStopProcessesAndDelete,
  onIgnoreProcessesAndDelete,
  worktreeId,
  executionHostId,
  worktreeName,
  nestedRemovalTarget,
  onNestedDeleted
}: DeleteWorktreeFailureToastOptions): void {
  const toastCopy = getDeleteWorktreeToastCopy(
    worktreeName,
    forceDeleteReason,
    error,
    lockReason ?? null,
    workspaceProcesses,
    workspaceProcessesNested ?? null
  )
  const showToast = toastCopy.isDestructive ? toast.error : toast.info
  const id = deleteWorktreeFailureToastId({
    id: worktreeId,
    executionHostId: executionHostId ?? null
  })
  // A proven session refusal is the whole diagnosis; nested or lock text in its path must not add to it.
  const sessionRefusal = isStructuredSessionForceDeleteReason(forceDeleteReason)
  const nestedTarget =
    !sessionRefusal && isNestedWorktreeRemovalError(error) ? nestedRemovalTarget : undefined
  // Force Delete never stops processes outside Orca's terminals; this refusal gets its own consent.
  const canStopProcesses =
    forceDeleteReason === 'running-workspace-processes' &&
    (workspaceProcesses?.length ?? 0) > 0 &&
    onStopProcessesAndDelete !== undefined &&
    onIgnoreProcessesAndDelete !== undefined

  // Custom content gives multiline errors their own line instead of squeezing them into Sonner’s action/title row.
  showToast(toastCopy.title, {
    id,
    description: (
      <DeleteWorktreeFailureToastBody
        description={toastCopy.description}
        canForceDelete={canForceDelete && !canStopProcesses}
        canWaiveArchiveHook={canWaiveArchiveHook === true}
        canStopProcesses={canStopProcesses}
        showViewChanges={
          !(
            canStopProcesses ||
            (!sessionRefusal && isLockedWorktreeRemovalError(error)) ||
            (forceDeleteReason === 'submodules' && !error.includes(SUBMODULE_DIRTY_REMOVAL_DETAIL))
          ) || hasKnownChanges === true
        }
        onViewChanges={onViewChanges}
        onForceDelete={onForceDelete}
        onAlwaysForceDelete={onAlwaysForceDelete}
        onDeleteAnyway={onDeleteAnyway}
        onStopProcessesAndDelete={onStopProcessesAndDelete}
        onIgnoreProcessesAndDelete={onIgnoreProcessesAndDelete}
        toastId={id}
        nestedRemovalTarget={nestedTarget}
        worktreeName={worktreeName}
        onNestedDeleted={onNestedDeleted}
      />
    ),
    // A toast offering a destructive choice must not expire before the user reads the reason.
    duration: canForceDelete || canWaiveArchiveHook === true || nestedTarget ? Infinity : 10000,
    dismissible: true
  })
}
