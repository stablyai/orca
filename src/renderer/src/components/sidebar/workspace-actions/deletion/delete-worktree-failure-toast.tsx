// @protected-copy
import React, { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import {
  DELETE_WORKTREE_FAILURE_TOAST_MS,
  deleteWorktreeFailureToastId,
  getDeleteWorktreeToastCopy
} from './delete-worktree-toast'
import { isSameWorktreeInstance } from './worktree-delete-request'
import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { WorktreeForceDeleteButton } from './WorktreeForceDeleteButton'
import { isNestedWorktreeRemovalError } from '#shared/worktree/removal/nested-removal'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { findIndexedWorktrees } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  isLockedWorktreeRemovalError,
  isStructuredSessionForceDeleteReason,
  SUBMODULE_DIRTY_REMOVAL_DETAIL,
  type WorktreeForceDeleteReason,
  type WorktreeRemovalTarget
} from '#shared/worktree/removal/removal'

const LazyDeleteNestedWorktreesDialog = lazyWithRetry(
  () =>
    import('./DeleteNestedWorktreesDialog').then((module) => ({
      default: module.DeleteNestedWorktreesDialog
    })),
  { reloadKey: 'delete-nested-worktrees-dialog' }
)

export type DeleteWorktreeFailureToastOptions = {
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
  onRunScriptAgain?: () => void
  worktreeId: string
  executionHostId?: ExecutionHostId | null
  worktreeName: string
  nestedRemovalTarget?: WorktreeRemovalTarget
  onNestedDeleted?: () => void
  /** The workspace is inside an offline distro: Orca can only forget it. */
  onRemoveFromOrca?: () => void
  /** A git worktree row: dismiss once the store no longer lists it. */
  dismissWhenRowRemoved?: boolean
  /** The refused row's instance: a replacement at the same path counts as removed. */
  instanceId?: string
}

/** Whether the store still lists the refused workspace on the host the toast names. */
function useWorktreeStillListed(
  worktreeId: string,
  executionHostId: ExecutionHostId | null | undefined,
  instanceId: string | undefined,
  enabled: boolean
): boolean {
  return useAppStoreFields(
    ['worktreesByRepo'],
    (state) =>
      !enabled ||
      findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId).some(
        (row) =>
          (!executionHostId || (row.hostId ?? LOCAL_EXECUTION_HOST_ID) === executionHostId) &&
          isSameWorktreeInstance(row.instanceId, instanceId)
      )
  )
}

const WORKSPACE_NAME_TOKEN = '\u0000'

function DeleteWorktreeFailureWorkspaceBadge({ name }: { name: string }): React.JSX.Element {
  const labelRef = useRef<HTMLSpanElement>(null)
  const [tooltipOpen, setTooltipOpen] = useState(false)

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      setTooltipOpen(false)
      return
    }
    const label = labelRef.current
    if (label && label.scrollWidth > label.clientWidth) {
      setTooltipOpen(true)
    }
  }

  return (
    <Tooltip open={tooltipOpen} onOpenChange={handleOpenChange}>
      <TooltipTrigger asChild>
        <Badge variant="inlineEntity" tabIndex={0}>
          <span ref={labelRef} className="truncate">
            {name}
          </span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={6}
        wrap="normal"
        className="max-w-[min(24rem,calc(100vw-2rem))]"
      >
        <span className="break-all">{name}</span>
      </TooltipContent>
    </Tooltip>
  )
}

function DeleteWorktreeFailureToastTitle({
  worktreeName
}: {
  worktreeName: string
}): React.JSX.Element {
  const t = useTranslate()
  const trimmedName = worktreeName.trim()
  if (!trimmedName) {
    return (
      <>
        {t('auto.components.sidebar.delete.worktree.flow.ae57cbf6e4', 'Failed to delete workspace')}
      </>
    )
  }

  const template = t(
    'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
    'Failed to delete workspace {{value0}}',
    { value0: WORKSPACE_NAME_TOKEN }
  )
  const tokenIndex = template.indexOf(WORKSPACE_NAME_TOKEN)
  if (tokenIndex === -1) {
    return <>{template}</>
  }

  return (
    <span className="leading-6">
      {template.slice(0, tokenIndex)}
      <DeleteWorktreeFailureWorkspaceBadge name={trimmedName} />
      {template.slice(tokenIndex + WORKSPACE_NAME_TOKEN.length)}
    </span>
  )
}

function DeleteWorktreeFailureToastBody({
  worktreeId,
  executionHostId,
  dismissWhenRowRemoved,
  instanceId,
  description,
  canForceDelete,
  canWaiveArchiveHook,
  showViewChanges,
  onViewChanges,
  onForceDelete,
  onAlwaysForceDelete,
  onDeleteAnyway,
  onRunScriptAgain,
  toastId,
  nestedRemovalTarget,
  worktreeName,
  onNestedDeleted,
  onRemoveFromOrca
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId | null
  dismissWhenRowRemoved: boolean
  instanceId?: string
  description?: string
  canForceDelete: boolean
  canWaiveArchiveHook: boolean
  showViewChanges: boolean
  onViewChanges: () => void
  onForceDelete: () => void
  onAlwaysForceDelete?: () => Promise<void>
  onDeleteAnyway: () => void
  onRunScriptAgain?: () => void
  toastId: string
  nestedRemovalTarget?: WorktreeRemovalTarget
  worktreeName: string
  onNestedDeleted?: () => void
  onRemoveFromOrca?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // A row removed or replaced another way: its buttons would act on nothing, or on the replacement.
  const listed = useWorktreeStillListed(
    worktreeId,
    executionHostId,
    instanceId,
    dismissWhenRowRemoved
  )
  useEffect(() => {
    if (!listed) {
      toast.dismiss(toastId)
    }
  }, [listed, toastId])
  // Deleting a folder workspace leaves its files on disk, so its button does not ask.
  const asksInDialog = onRunScriptAgain !== undefined
  // The question would take the open dialog's place, and what is typed there.
  const waitsForDialog = useAppStoreKey('activeModal', (modal) => asksInDialog && modal !== 'none')
  const viewChanges = (): void => {
    toast.dismiss(toastId)
    onViewChanges()
  }
  const deleteAnyway = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (asksInDialog) {
      event.currentTarget.blur()
    }
    toast.dismiss(toastId)
    onDeleteAnyway()
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      {description ? (
        <p className="scrollbar-sleek -mx-1 max-h-[min(13.125rem,100vh-9rem)] min-w-0 overflow-y-auto rounded-sm px-1 text-sm leading-5 break-words whitespace-pre-wrap text-popover-foreground/80 outline-none select-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          {description}
        </p>
      ) : null}
      {canWaiveArchiveHook && waitsForDialog ? (
        <p role="status" className="text-sm leading-5 text-muted-foreground">
          {t('worktree.delete.closeDialogFirst', 'Close the open dialog first.')}
        </p>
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
        {onRemoveFromOrca ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              toast.dismiss(toastId)
              onRemoveFromOrca()
            }}
          >
            {t('auto.components.sidebar.ForgetSshWorkspaceDialog.forget', 'Remove from Orca')}
          </Button>
        ) : null}
        {canWaiveArchiveHook ? (
          <div
            className="flex flex-wrap justify-end gap-2"
            // Sonner hands the focus back when it leaves, out of the dialog a button opens: keep or blur it first.
            {...(asksInDialog ? keepFocusPressProps : undefined)}
            // A press on a waiting button must not count as one outside the open dialog.
            onPointerDown={waitsForDialog ? (event) => event.stopPropagation() : undefined}
          >
            {onRunScriptAgain ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={waitsForDialog}
                onClick={(event) => {
                  event.currentTarget.blur()
                  toast.dismiss(toastId)
                  onRunScriptAgain()
                }}
              >
                {t('worktree.delete.runScriptAgain', 'Run Script Again')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={waitsForDialog}
              onClick={deleteAnyway}
            >
              {t('auto.components.sidebar.delete.worktree.failure.archive.waiver', 'Delete Anyway')}
            </Button>
          </div>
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
  onRunScriptAgain,
  worktreeId,
  executionHostId,
  worktreeName,
  nestedRemovalTarget,
  onNestedDeleted,
  onRemoveFromOrca,
  dismissWhenRowRemoved,
  instanceId
}: DeleteWorktreeFailureToastOptions): void {
  const toastCopy = getDeleteWorktreeToastCopy(
    worktreeName,
    forceDeleteReason,
    error,
    lockReason ?? null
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

  // Custom content gives multiline errors their own line instead of squeezing them into Sonner’s action/title row.
  const mayBeDone = error === outcomeUnknownText()
  showToast(mayBeDone ? error : <DeleteWorktreeFailureToastTitle worktreeName={worktreeName} />, {
    id,
    description: (
      <DeleteWorktreeFailureToastBody
        worktreeId={worktreeId}
        executionHostId={executionHostId}
        dismissWhenRowRemoved={dismissWhenRowRemoved === true}
        instanceId={instanceId}
        description={mayBeDone ? worktreeName : toastCopy.description}
        canForceDelete={canForceDelete}
        canWaiveArchiveHook={canWaiveArchiveHook === true}
        showViewChanges={
          !(
            (!sessionRefusal && isLockedWorktreeRemovalError(error)) ||
            (forceDeleteReason === 'submodules' && !error.includes(SUBMODULE_DIRTY_REMOVAL_DETAIL))
          ) || hasKnownChanges === true
        }
        onViewChanges={onViewChanges}
        onForceDelete={onForceDelete}
        onAlwaysForceDelete={onAlwaysForceDelete}
        onDeleteAnyway={onDeleteAnyway}
        onRunScriptAgain={onRunScriptAgain}
        toastId={id}
        nestedRemovalTarget={nestedTarget}
        worktreeName={worktreeName}
        onNestedDeleted={onNestedDeleted}
        onRemoveFromOrca={onRemoveFromOrca}
      />
    ),
    // A toast offering a destructive choice must not expire before the user reads the reason.
    duration:
      canForceDelete || canWaiveArchiveHook === true || nestedTarget || onRemoveFromOrca
        ? Infinity
        : DELETE_WORKTREE_FAILURE_TOAST_MS,
    // Replaces a plain fallback toast with this id, whose own button would otherwise stay.
    action: undefined,
    dismissible: true
  })
}
