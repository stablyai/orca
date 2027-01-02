// @protected-copy
import { Fragment, useId } from 'react'
import { ChevronRight, Folder, Workflow } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { RemovalUnsavedFile } from './other-window-unsaved-files'
import type { Worktree } from '#shared/worktree/types'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import {
  DeleteWorktreeChangesFileList,
  deleteWorktreeUnsavedLossText
} from './DeleteWorktreeChangesFileList'
import { DeleteWorktreeLocalFilesList } from './DeleteWorktreeLocalFilesHint'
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

type RowFindings = {
  /** Git reports changes but could not count them. */
  uncountedChanges: boolean
  hasUnsaved: boolean
  gitUnavailable: boolean
  localOnlyFiles: WorktreeAtRiskLocalFiles | undefined
  localOnlyCount: number
  localOnlyUnknown: boolean
  checking: boolean
  gitChecked: boolean
  changedFileCount: number
  hasFileList: boolean
}

/** What the checks found. A kept workspace loses nothing and a folder has no git state to check. */
function rowFindings(row: WorktreeReviewRow): RowFindings {
  const { kept, checkState, ignored } = row
  const needsGitCheck = !kept && !row.isFolder
  const localOnlyFiles = ignored?.status === 'complete' ? ignored.files : undefined
  const localOnlyCount = localOnlyFiles?.count ?? 0
  const hasUnsaved = !kept && row.unsaved.length > 0
  // A damaged reply can lack `complete`, which means not checked.
  const localOnlyUnknown =
    needsGitCheck &&
    ((localOnlyFiles !== undefined && !localOnlyFiles.complete) ||
      ignored?.status === 'unsupported')
  const changedFileCount = row.preview?.files.length ?? 0
  return {
    uncountedChanges: row.changeCount === 0,
    hasUnsaved,
    gitUnavailable: needsGitCheck && checkState === 'unavailable',
    localOnlyFiles,
    localOnlyCount,
    localOnlyUnknown,
    checking: needsGitCheck && (checkState === 'checking' || ignored?.status === 'checking'),
    gitChecked: needsGitCheck && checkState === 'complete',
    changedFileCount,
    hasFileList: changedFileCount > 0 || row.unsaved.length > 0 || localOnlyCount > 0
  }
}

function rowStatusSegments(
  row: WorktreeReviewRow,
  findings: RowFindings,
  t: Translate
): WorktreeStatusSegment[] {
  if (row.kept) {
    return [{ text: t('worktree.delete.keptShort', 'Kept'), tone: 'muted' }]
  }
  const segments: WorktreeStatusSegment[] = []
  const uncommitted = formatUncommittedShort(row.changeCount ?? 0, findings.uncountedChanges, t)
  if (uncommitted) {
    segments.push({ text: uncommitted, tone: 'danger' })
  }
  const unsaved = findings.hasUnsaved ? deleteWorktreeUnsavedLossText(row.unsaved.length, t) : null
  if (unsaved) {
    segments.push({ text: unsaved, tone: 'warning' })
  }
  if (findings.gitUnavailable || findings.localOnlyUnknown) {
    segments.push({
      text: t('worktree.delete.notCheckedShort', 'Not checked'),
      tone: 'warning'
    })
  }
  const { localOnlyFiles, localOnlyCount: count } = findings
  if (count > 0) {
    segments.push({
      text:
        localOnlyFiles?.complete === false
          ? t('components.workspace.delete.localOnlyFiles.shortPlus', '{{count}}+ local-only', {
              count
            })
          : t('components.workspace.delete.localOnlyFiles.short', '{{count}} local-only', {
              count
            }),
      tone: 'muted'
    })
  }
  if (findings.checking) {
    segments.push({
      text: t('components.workspace.delete.changes.checkingShort', 'Checking…'),
      tone: 'muted'
    })
  }
  return segments
}

function keptReason(row: WorktreeReviewRow, keepChildren: boolean, t: Translate): string {
  if (!keepChildren) {
    return t(
      'auto.components.sidebar.DeleteWorktreeDialog.gitBlocksMainWorktree',
      'Git does not allow removing the main worktree.'
    )
  }
  return row.isDirectChild
    ? t('worktree.delete.childrenPreservedShort', 'Will become a top-level workspace.')
    : t('worktree.delete.grandchildPreservedShort', 'Will stay nested under its parent workspace.')
}

/** Shown only when no finding says more. */
function nothingFoundText({ checking, gitChecked }: RowFindings, t: Translate): string | null {
  if (checking) {
    return t('components.workspace.delete.changes.checking', 'Checking for changes…')
  }
  return gitChecked ? t('components.workspace.delete.changes.none', 'No uncommitted changes') : null
}

function DeletedRowDetails({
  row,
  findings
}: {
  row: WorktreeReviewRow
  findings: RowFindings
}): React.JSX.Element {
  const t = useTranslate()
  const { changedFileCount, gitUnavailable, localOnlyFiles } = findings
  const unlistedChanges = findings.uncountedChanges && changedFileCount === 0
  const localOnlyIncomplete = localOnlyFiles && !localOnlyFiles.complete
  const localOnlyUnsupported = row.ignored?.status === 'unsupported'
  const nothingFound =
    findings.hasFileList ||
    unlistedChanges ||
    gitUnavailable ||
    localOnlyIncomplete ||
    localOnlyUnsupported
      ? null
      : nothingFoundText(findings, t)
  return (
    <>
      {unlistedChanges ? (
        <p className="text-destructive">
          {t('worktree.delete.uncountedDirtyDetail', 'Uncommitted changes (file list unavailable)')}
        </p>
      ) : null}
      {changedFileCount > 0 || row.unsaved.length > 0 ? (
        <DeleteWorktreeChangesFileList preview={row.preview} unsavedFiles={row.unsaved} />
      ) : null}
      {gitUnavailable ? (
        <p className="text-status-warning-text">
          {t('components.workspace.delete.changes.unavailable', 'Changes could not be checked')}
        </p>
      ) : null}
      {localOnlyFiles && (localOnlyFiles.count > 0 || localOnlyIncomplete) ? (
        <DeleteWorktreeLocalFilesList files={localOnlyFiles} />
      ) : localOnlyUnsupported ? (
        <p className="text-muted-foreground">
          {t(
            'components.workspace.delete.localOnlyFiles.unavailable',
            'Local-only files not checked'
          )}
        </p>
      ) : null}
      {nothingFound ? <p className="text-muted-foreground">{nothingFound}</p> : null}
    </>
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
  const findings = rowFindings(row)
  const statusSegments = rowStatusSegments(row, findings, t)
  const statusText =
    statusSegments.length > 0
      ? statusSegments.map((s) => s.text).join(' · ')
      : findings.gitChecked
        ? t('components.workspace.delete.changes.none', 'No uncommitted changes')
        : undefined

  return (
    <li className="min-w-0">
      <span className="sr-only" aria-live="polite">
        {statusText === undefined ? '' : `${row.worktree.displayName}: ${statusText}`}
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
            <p className="text-muted-foreground">{keptReason(row, keepChildren, t)}</p>
          ) : (
            <DeletedRowDetails row={row} findings={findings} />
          )}
        </div>
      </Collapse>
    </li>
  )
}
