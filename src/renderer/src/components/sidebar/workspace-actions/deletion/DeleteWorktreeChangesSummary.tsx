// @protected-copy
import { memo, useState, type JSX } from 'react'
import { Check, Folder } from 'lucide-react'
import { DialogDisclosure } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { Worktree } from '#shared/worktree/types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { DeleteWorktreeLocalFilesList } from './DeleteWorktreeLocalFilesHint'
import {
  DeleteWorktreeChangesFileList,
  deleteWorktreeLossLine,
  type DeleteWorktreeUnsavedFile
} from './DeleteWorktreeChangesFileList'
import { describeDeleteWorktreeLoss } from './delete-worktree-loss-description'
import { useDeleteWorktreeLineFit } from './use-delete-worktree-line-fit'
import type {
  DeleteWorktreeChangeCheckState,
  DeleteWorktreeDirtyChangePreview
} from './delete-worktree-dirty-change-counts'

export { deleteWorktreeLossLine }

type UnsavedFile = DeleteWorktreeUnsavedFile

/** What deleting one workspace loses, as one fixed-height line; the files sit behind it. */
export function DeleteWorktreeChangesSummary({
  worktree,
  dirtyChanges,
  unsavedFiles,
  atRiskLocalFilesByIdentity
}: {
  worktree: Worktree
  dirtyChanges: {
    counts: ReadonlyMap<string, number>
    checkStates: ReadonlyMap<string, DeleteWorktreeChangeCheckState>
    previews: ReadonlyMap<string, DeleteWorktreeDirtyChangePreview>
  }
  unsavedFiles: readonly UnsavedFile[]
  atRiskLocalFilesByIdentity: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
}): JSX.Element | null {
  const t = useTranslate()
  const identity = getWorktreeHostIdentity(worktree)
  const key = worktree.hostId ? identity : worktree.id
  const changeCount = dirtyChanges.counts.get(key)
  const checkState = dirtyChanges.checkStates.get(key)
  const preview = dirtyChanges.previews.get(key)
  const localFilesState = atRiskLocalFilesByIdentity.get(identity)
  const atRiskLocalFiles =
    localFilesState?.status === 'complete' ? localFilesState.files : undefined
  // Auto-open only for established uncommitted working-tree changes (not unsaved-only).
  const hasEstablishedUncommitted = changeCount !== undefined
  const [autoOpened, setAutoOpened] = useState(hasEstablishedUncommitted)
  if (hasEstablishedUncommitted && !autoOpened) {
    setAutoOpened(true)
  }
  const [userOpenChoice, setUserOpenChoice] = useState<boolean | null>(null)
  const open = userOpenChoice ?? autoOpened
  const [focused, setFocused] = useState(false)
  const loss = describeDeleteWorktreeLoss(
    {
      changeCount,
      checkState,
      unsavedCount: unsavedFiles.length,
      localFilesState,
      // An open panel outlives its last loss (e.g. an autosave), so it never collapses on its own.
      staysOpen: open || focused
    },
    t
  )
  const { rowRef, textRef, noteRef, fit } = useDeleteWorktreeLineFit(loss !== null)
  const changedFiles = preview?.files ?? []
  const ignoredPaths = atRiskLocalFiles?.paths ?? atRiskLocalFiles?.samplePaths ?? []
  const hasDetails = changedFiles.length > 0 || unsavedFiles.length > 0 || ignoredPaths.length > 0
  // An open or focused toggle outlives its last loss, so an autosave never collapses or unfocuses it.
  const keepsToggle = hasDetails || open || focused
  // A toggle that exists only because of clipping takes the chevron's room from the text itself.
  // A toggle kept for its file list also loses the chevron's room.
  const clipped = fit.need > fit.room - (keepsToggle ? fit.chevronRoom : 0)
  const expandable = keepsToggle || clipped
  if (!loss) {
    return null
  }
  const { tone, text, note, uncommittedText, unsavedText, stillCheckingLabel } = loss
  const fullText = note ? `${text} · ${note}` : text
  const hasChangedOrUnsaved = changedFiles.length > 0 || unsavedFiles.length > 0
  const hasIgnored = ignoredPaths.length > 0 && atRiskLocalFiles !== undefined
  const showSectionHeaders = hasChangedOrUnsaved && hasIgnored
  const sectionLabelClass =
    'mb-1.5 font-sans text-3xs font-semibold uppercase tracking-wider text-muted-foreground'
  const line = (
    <span className="flex min-w-0 items-center gap-2 leading-5" title={fullText}>
      <span
        aria-hidden="true"
        className={`flex size-4 shrink-0 items-center justify-center ${tone === 'checking' ? 'text-muted-foreground' : ''}`}
      >
        {tone === 'checking' ? (
          <LoadingSpinner className="size-3.5" />
        ) : tone === 'clean' ? (
          <Check className="size-3.5 text-status-success" />
        ) : (
          <Folder className="size-4 text-muted-foreground" />
        )}
      </span>
      <span
        ref={textRef}
        className={`min-w-0 truncate leading-5 ${
          tone === 'danger'
            ? 'font-medium text-destructive'
            : tone === 'warning'
              ? 'font-medium text-status-warning-text'
              : ''
        }`}
      >
        {uncommittedText && unsavedText ? (
          <>
            <span>{uncommittedText}</span>
            <span className="font-normal text-muted-foreground"> · </span>
            <span className="font-medium text-status-warning-text">{unsavedText}</span>
          </>
        ) : (
          text
        )}
      </span>
      {note ? (
        // A zero flex basis gives the note only leftover room, so the main sentence stays whole.
        // Its gap is inner padding the outer box can clip, so a zero-width note leaves no gap.
        <span className="-ml-1.5 min-w-0 flex-1 overflow-hidden">
          <span
            ref={noteRef}
            className={`block truncate pl-1.5 leading-5 text-muted-foreground ${fit.noteTooNarrow ? 'invisible' : ''}`}
          >
            · {note}
          </span>
        </span>
      ) : null}
      {stillCheckingLabel ? (
        <>
          <span
            aria-hidden="true"
            className="flex shrink-0 -translate-y-[0.5px] text-muted-foreground"
          >
            <LoadingSpinner className="size-3" />
          </span>
          <span className="sr-only">{stillCheckingLabel}</span>
        </>
      ) : null}
    </span>
  )
  const toneClassName =
    tone === 'danger'
      ? 'text-destructive'
      : tone === 'warning'
        ? 'text-status-warning-text'
        : 'text-muted-foreground'
  return (
    <div
      ref={rowRef}
      aria-live="polite"
      className="min-w-0"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        const row = event.currentTarget
        // Unmount the toggle only after focus lands, or Tab would fall back to the dialog.
        setTimeout(() => setFocused(row.contains(document.activeElement)))
      }}
    >
      {expandable ? (
        <DialogDisclosure
          label={line}
          variant="code"
          status="muted"
          open={open}
          onOpenChange={(next) => {
            setUserOpenChoice(next)
          }}
        >
          {clipped || !hasDetails ? (
            <p
              className={`font-sans text-xs leading-snug text-foreground ${hasDetails ? 'mb-2 border-b border-border/60 pb-2' : ''}`}
            >
              {fullText}
            </p>
          ) : null}
          {hasChangedOrUnsaved && (
            <div>
              {showSectionHeaders && (
                <div className={sectionLabelClass}>
                  {t('worktree.delete.loss.uncountedChanges', 'Uncommitted changes')}
                </div>
              )}
              <DeleteWorktreeChangesFileList preview={preview} unsavedFiles={unsavedFiles} />
            </div>
          )}
          {hasIgnored && (
            <div className={hasChangedOrUnsaved ? 'mt-2.5 border-t border-border/60 pt-2.5' : ''}>
              {showSectionHeaders && (
                <div className={sectionLabelClass}>
                  {t('components.workspace.delete.localOnlyFiles.sectionTitle', 'Local-only files')}
                </div>
              )}
              <MemoLocalFilesList files={atRiskLocalFiles} />
            </div>
          )}
        </DialogDisclosure>
      ) : (
        <p
          className={`flex h-5 min-w-0 items-center gap-1.5 text-[13px] leading-5 ${toneClassName}`}
        >
          {line}
        </p>
      )}
    </div>
  )
}

// The ignored-files list changes only when its scan publishes, never on focus or resize.
const MemoLocalFilesList = memo(DeleteWorktreeLocalFilesList)
