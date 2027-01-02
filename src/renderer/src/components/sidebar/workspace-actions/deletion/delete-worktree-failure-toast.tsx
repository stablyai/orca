// @protected-copy
import React, { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '../../../ui/button'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import {
  DELETE_WORKTREE_FAILURE_TOAST_MS,
  deleteWorktreeFailureToastId,
  getDeleteWorktreeToastCopy
} from './delete-worktree-toast'
import { isSameWorktreeInstance } from './worktree-delete-request'
import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { splitWorktreeId } from '#shared/worktree/id'
import { WorktreeForceDeleteButton } from './WorktreeForceDeleteButton'
import { isNestedWorktreeRemovalError } from '#shared/worktree/removal/nested-removal'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { useAppStoreFields } from '@/store/use-app-store-keys'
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

const GIT_TIMEOUT_MESSAGE = 'git timed out.'

/** The card already names the workspace, so keep only the reason and hand back the path separately. */
function splitRemovalError(
  error: string,
  worktreeId: string
): { reason: string; worktreePath?: string } {
  const worktreePath = splitWorktreeId(worktreeId)?.worktreePath
  if (!worktreePath) {
    return { reason: error }
  }
  const prefix = [
    `Failed to delete worktree at ${worktreePath}.`,
    `Failed to force delete worktree at ${worktreePath}.`
  ].find((candidate) => error.startsWith(candidate))
  return prefix ? { reason: error.slice(prefix.length).trim(), worktreePath } : { reason: error }
}

function DeleteWorktreeFailureWorkspaceName({
  name,
  worktreePath
}: {
  name: string
  worktreePath?: string
}): React.JSX.Element {
  const labelRef = useRef<HTMLSpanElement>(null)
  const [tooltipOpen, setTooltipOpen] = useState(false)

  const handleOpenChange = (nextOpen: boolean): void => {
    const label = labelRef.current
    const truncated = label !== null && label.scrollWidth > label.clientWidth
    setTooltipOpen(nextOpen && (truncated || worktreePath !== undefined))
  }

  return (
    <Tooltip open={tooltipOpen} onOpenChange={handleOpenChange}>
      <TooltipTrigger asChild>
        <span
          ref={labelRef}
          tabIndex={0}
          className="mt-2.5 block cursor-default truncate rounded-md bg-foreground/5 px-2.5 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {name}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={6}
        wrap="normal"
        className="max-w-[min(24rem,calc(100vw-2rem))]"
      >
        <span className="block break-words">{name}</span>
        {worktreePath ? (
          <span className="mt-0.5 block font-mono break-all opacity-70">{worktreePath}</span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  )
}

function DeleteWorktreeFailureToastCard({
  worktreeId,
  executionHostId,
  dismissWhenRowRemoved,
  instanceId,
  title,
  worktreePath,
  description,
  canForceDelete,
  canWaiveArchiveHook,
  showViewChanges,
  onViewChanges,
  onForceDelete,
  onAlwaysForceDelete,
  onDeleteAnyway,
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
  title?: string
  worktreePath?: string
  description?: string
  canForceDelete: boolean
  canWaiveArchiveHook: boolean
  showViewChanges: boolean
  onViewChanges: () => void
  onForceDelete: () => void
  onAlwaysForceDelete?: () => Promise<void>
  onDeleteAnyway: () => void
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
  const viewChanges = (): void => {
    toast.dismiss(toastId)
    onViewChanges()
  }
  const deleteAnyway = (): void => {
    toast.dismiss(toastId)
    onDeleteAnyway()
  }

  const trimmedName = worktreeName.trim()

  return (
    <div
      data-toast-card
      className="relative w-full rounded-xl border border-foreground/10 bg-[var(--notice-surface)] p-4 text-[13px] leading-5 text-popover-foreground shadow-notice dark:bg-[color-mix(in_srgb,var(--notice-surface)_78%,black)] dark:[--secondary:color-mix(in_srgb,var(--foreground)_10%,transparent)]"
    >
      <p className="pr-7 font-medium [overflow-wrap:anywhere]">
        {title ??
          t(
            'auto.components.sidebar.delete.worktree.flow.ae57cbf6e4',
            'Failed to delete workspace'
          )}
      </p>
      {trimmedName ? (
        <DeleteWorktreeFailureWorkspaceName name={trimmedName} worktreePath={worktreePath} />
      ) : null}
      {/* A short reason shares the actions' line; a long one takes its own and the actions wrap below. */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3 empty:hidden">
        {description ? (
          <p
            tabIndex={0}
            className="scrollbar-sleek max-h-[min(13.125rem,100vh-9rem)] min-w-0 overflow-y-auto rounded-sm text-pretty whitespace-pre-wrap text-[var(--notice-description)] outline-none select-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [overflow-wrap:anywhere]"
          >
            {description}
          </p>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 empty:hidden">
          {showViewChanges ? (
            <Button type="button" variant="secondary" size="toolbar" onClick={viewChanges}>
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
              soft
              onForceDelete={onForceDelete}
              onAlwaysForceDelete={onAlwaysForceDelete}
            />
          ) : null}
          {onRemoveFromOrca ? (
            <Button
              type="button"
              variant="secondary"
              size="toolbar"
              onClick={() => {
                toast.dismiss(toastId)
                onRemoveFromOrca()
              }}
            >
              {t('auto.components.sidebar.ForgetSshWorkspaceDialog.forget', 'Remove from Orca')}
            </Button>
          ) : null}
          {canWaiveArchiveHook ? (
            <Button type="button" variant="destructive-soft" size="toolbar" onClick={deleteAnyway}>
              {t('auto.components.sidebar.delete.worktree.failure.archive.waiver', 'Delete Anyway')}
            </Button>
          ) : null}
        </div>
      </div>
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        data-close-button
        aria-label={t('auto.components.ui.sonner.closeToast', 'Close toast')}
        {...keepPaneFocusPressProps}
        onClick={() => toast.dismiss(toastId)}
        // Why !: Sonner paints every data-close-button, which would drop the muted ink and hover fill.
        className="absolute top-3.5 right-2 bg-transparent! text-muted-foreground! hover:bg-accent! hover:text-accent-foreground!"
      >
        <X className="size-3.5" aria-hidden="true" />
      </Button>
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
  const id = deleteWorktreeFailureToastId({
    id: worktreeId,
    executionHostId: executionHostId ?? null
  })
  // A proven session refusal is the whole diagnosis; nested or lock text in its path must not add to it.
  const sessionRefusal = isStructuredSessionForceDeleteReason(forceDeleteReason)
  const nestedTarget =
    !sessionRefusal && isNestedWorktreeRemovalError(error) ? nestedRemovalTarget : undefined

  const mayBeDone = error === outcomeUnknownText()
  const { reason, worktreePath } = splitRemovalError(toastCopy.description ?? '', worktreeId)
  const description =
    reason === GIT_TIMEOUT_MESSAGE
      ? translate(
          'auto.components.sidebar.delete.worktree.toast.gitTimedOut',
          'Git took too long to respond.'
        )
      : reason
  toast.custom(
    () => (
      <DeleteWorktreeFailureToastCard
        worktreeId={worktreeId}
        executionHostId={executionHostId}
        dismissWhenRowRemoved={dismissWhenRowRemoved === true}
        instanceId={instanceId}
        title={mayBeDone ? error : undefined}
        worktreePath={worktreePath}
        description={mayBeDone ? undefined : description}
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
        toastId={id}
        nestedRemovalTarget={nestedTarget}
        worktreeName={worktreeName}
        onNestedDeleted={onNestedDeleted}
        onRemoveFromOrca={onRemoveFromOrca}
      />
    ),
    {
      id,
      className: 'w-[var(--width)]',
      closeButton: false,
      unstyled: true,
      // A toast offering a destructive choice must not expire before the user reads the reason.
      duration:
        canForceDelete || canWaiveArchiveHook === true || nestedTarget || onRemoveFromOrca
          ? Infinity
          : DELETE_WORKTREE_FAILURE_TOAST_MS,
      // Replaces a plain fallback toast with this id, whose own button would otherwise stay.
      action: undefined,
      dismissible: true
    }
  )
}
