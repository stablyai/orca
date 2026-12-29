// @protected-copy
import { Fragment, useId } from 'react'
import { ChevronRight, Folder, Workflow } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { RemovalUnsavedFile } from './other-window-unsaved-files'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  DeleteWorktreeChangesFileList,
  deleteWorktreeUnsavedLossText
} from './DeleteWorktreeChangesFileList'
import { DeleteWorktreeLocalFilesList, repositoryLossLabel } from './DeleteWorktreeLocalFilesHint'
import type {
  DeleteWorktreeChangeCheckState,
  DeleteWorktreeDirtyChangePreview
} from './delete-worktree-dirty-change-counts'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'

export type WorktreeStatusSegment = {
  text: string
  tone: 'danger' | 'warning' | 'muted'
}

export type WorktreeReviewRow = {
  worktree: Worktree
  identity: string
  isParent: boolean
  isDirectChild: boolean
  isFolder: boolean
  kept: boolean
  changeCount: number | undefined
  checkState: DeleteWorktreeChangeCheckState | undefined
  preview: DeleteWorktreeDirtyChangePreview | undefined
  ignored: DeleteWorktreeLocalFilesState | undefined
  unsaved: readonly RemovalUnsavedFile[]
}

export function formatUncommittedShort(
  changeCount: number,
  hasUncountedDirty: boolean,
  t: Translate
): string | null {
  if (changeCount > 0 && hasUncountedDirty) {
    return t('worktree.delete.loss.uncommittedPlusShort', '{{count}}+ uncommitted', {
      count: changeCount
    })
  }
  if (changeCount > 0) {
    return t('worktree.delete.loss.uncommittedShort', '{{count}} uncommitted', {
      count: changeCount
    })
  }
  if (hasUncountedDirty) {
    return t('worktree.delete.loss.uncountedShort', 'Uncommitted')
  }
  return null
}

function segmentToneClass(tone: WorktreeStatusSegment['tone']): string {
  if (tone === 'danger') {
    return 'font-medium text-destructive'
  }
  if (tone === 'warning') {
    return 'font-medium text-status-warning-text'
  }
  return 'text-muted-foreground'
}

export function StatusSegmentList({
  segments,
  wrap = false,
  className
}: {
  segments: readonly WorktreeStatusSegment[]
  wrap?: boolean
  className?: string
}): React.JSX.Element {
  const fullText = segments.map((s) => s.text).join(' · ')
  if (wrap) {
    return (
      <span
        className={cn(
          'flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 leading-snug',
          className
        )}
        title={fullText}
      >
        {segments.map((segment, index) => (
          <span
            key={`${segment.tone}-${segment.text}`}
            className="inline-flex items-center gap-1 whitespace-nowrap"
          >
            {index > 0 ? (
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
            ) : null}
            <span className={segmentToneClass(segment.tone)}>{segment.text}</span>
          </span>
        ))}
      </span>
    )
  }
  return (
    <span className={cn('min-w-0 truncate whitespace-nowrap', className)} title={fullText}>
      {segments.map((segment, index) => (
        <Fragment key={`${segment.tone}-${segment.text}`}>
          {index > 0 ? <span className="text-muted-foreground"> · </span> : null}
          <span className={segmentToneClass(segment.tone)}>{segment.text}</span>
        </Fragment>
      ))}
    </span>
  )
}

export function DeleteWorktreeLineageRow({
  row,
  isExpanded,
  keepChildren,
  onToggle
}: {
  row: WorktreeReviewRow
  isExpanded: boolean
  keepChildren: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const drawerId = useId()
  const Icon = row.isParent ? Folder : Workflow
  const localOnlyFiles = row.ignored?.status === 'complete' ? row.ignored.files : undefined
  const localOnlyCount = localOnlyFiles?.count ?? 0
  const hasUnsaved = !row.kept && row.unsaved.length > 0
  const hasUnavailableGit = !row.kept && !row.isFolder && row.checkState === 'unavailable'
  const hasLocalOnlyFailure =
    !row.kept &&
    !row.isFolder &&
    ((localOnlyFiles !== undefined && !localOnlyFiles.complete) ||
      row.ignored?.status === 'unsupported')
  const hasNotChecked = hasUnavailableGit || hasLocalOnlyFailure
  const isChecking =
    !row.kept &&
    !row.isFolder &&
    (row.checkState === 'checking' || row.ignored?.status === 'checking')
  const gitCheckComplete = !row.kept && !row.isFolder && row.checkState === 'complete'

  const statusSegments: WorktreeStatusSegment[] = []
  if (row.kept) {
    statusSegments.push({ text: t('worktree.delete.keptShort', 'Kept'), tone: 'muted' })
  } else {
    const uncommittedText = formatUncommittedShort(row.changeCount ?? 0, row.changeCount === 0, t)
    if (uncommittedText) {
      statusSegments.push({ text: uncommittedText, tone: 'danger' })
    }
    const unsavedLossText = hasUnsaved ? deleteWorktreeUnsavedLossText(row.unsaved.length, t) : null
    if (unsavedLossText) {
      statusSegments.push({ text: unsavedLossText, tone: 'warning' })
    }
    if (hasNotChecked) {
      statusSegments.push({
        text: t('worktree.delete.notCheckedShort', 'Not checked'),
        tone: 'warning'
      })
    }
    const repositoryText = localOnlyFiles ? repositoryLossLabel(localOnlyFiles, t) : null
    if (repositoryText) {
      statusSegments.push({ text: repositoryText, tone: 'muted' })
    }
    const otherCount = localOnlyCount - (localOnlyFiles?.repositories?.length ?? 0)
    if (otherCount > 0) {
      statusSegments.push({
        text:
          localOnlyFiles?.complete === false
            ? t('components.workspace.delete.localOnlyFiles.shortPlus', '{{count}}+ local-only', {
                count: otherCount
              })
            : t('components.workspace.delete.localOnlyFiles.short', '{{count}} local-only', {
                count: otherCount
              }),
        tone: 'muted'
      })
    }
    if (isChecking) {
      statusSegments.push({
        text: t('components.workspace.delete.changes.checkingShort', 'Checking…'),
        tone: 'muted'
      })
    }
  }

  const statusAnnouncement =
    statusSegments.length > 0
      ? `${row.worktree.displayName}: ${statusSegments.map((s) => s.text).join(' · ')}`
      : gitCheckComplete
        ? `${row.worktree.displayName}: ${t('components.workspace.delete.changes.none', 'No uncommitted changes')}`
        : ''
  const hasFileList =
    (row.preview?.files.length ?? 0) > 0 || row.unsaved.length > 0 || localOnlyCount > 0
  const hasUncountedDirtyOnly = row.changeCount === 0 && (row.preview?.files.length ?? 0) === 0

  return (
    <li className="min-w-0">
      <span className="sr-only" aria-live="polite">
        {statusAnnouncement}
      </span>
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-controls={drawerId}
        onClick={onToggle}
        className="group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
          <Icon className="size-4 text-muted-foreground" />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <span
            className={cn(
              'min-w-0 truncate font-medium',
              row.kept ? 'text-muted-foreground' : 'text-foreground'
            )}
            title={row.worktree.displayName}
          >
            {row.worktree.displayName}
          </span>
          {statusSegments.length > 0 ? (
            <StatusSegmentList segments={statusSegments} wrap className="text-xs" />
          ) : null}
        </span>
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none',
            isExpanded && 'rotate-90 text-foreground'
          )}
        />
      </button>

      <Collapse id={drawerId} open={isExpanded} keepMounted>
        <div className="min-w-0 space-y-1.5 pb-2.5 pl-6 pt-0.5 text-xs">
          <div
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={row.worktree.path}
          >
            {row.worktree.path}
          </div>
          {row.kept ? (
            <p className="text-muted-foreground">
              {keepChildren
                ? row.isDirectChild
                  ? t(
                      'worktree.delete.childrenPreservedShort',
                      'Will become a top-level workspace.'
                    )
                  : t(
                      'worktree.delete.grandchildPreservedShort',
                      'Will stay nested under its parent workspace.'
                    )
                : t(
                    'auto.components.sidebar.DeleteWorktreeDialog.gitBlocksMainWorktree',
                    'Git does not allow removing the main worktree.'
                  )}
            </p>
          ) : (
            <>
              {hasUncountedDirtyOnly ? (
                <p className="text-destructive">
                  {t(
                    'worktree.delete.uncountedDirtyDetail',
                    'Uncommitted changes (file list unavailable)'
                  )}
                </p>
              ) : null}
              {(row.preview?.files.length ?? 0) > 0 || row.unsaved.length > 0 ? (
                <DeleteWorktreeChangesFileList preview={row.preview} unsavedFiles={row.unsaved} />
              ) : null}
              {hasUnavailableGit ? (
                <p className="text-status-warning-text">
                  {t(
                    'components.workspace.delete.changes.unavailable',
                    'Changes could not be checked'
                  )}
                </p>
              ) : null}
              {localOnlyFiles && (localOnlyFiles.count > 0 || !localOnlyFiles.complete) ? (
                <DeleteWorktreeLocalFilesList files={localOnlyFiles} />
              ) : row.ignored?.status === 'unsupported' ? (
                <p className="text-muted-foreground">
                  {t(
                    'components.workspace.delete.localOnlyFiles.unavailable',
                    'Local-only files not checked'
                  )}
                </p>
              ) : null}
              {!hasFileList &&
              !hasUncountedDirtyOnly &&
              !hasUnavailableGit &&
              !(localOnlyFiles && !localOnlyFiles.complete) &&
              row.ignored?.status !== 'unsupported' ? (
                isChecking ? (
                  <p className="text-muted-foreground">
                    {t('components.workspace.delete.changes.checking', 'Checking for changes…')}
                  </p>
                ) : gitCheckComplete ? (
                  <p className="text-muted-foreground">
                    {t('components.workspace.delete.changes.none', 'No uncommitted changes')}
                  </p>
                ) : null
              ) : null}
            </>
          )}
        </div>
      </Collapse>
    </li>
  )
}
