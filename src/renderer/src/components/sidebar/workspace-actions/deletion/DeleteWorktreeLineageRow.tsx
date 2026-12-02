// @protected-copy
import { useId } from 'react'
import { ChevronRight, Folder, Workflow } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { DeleteWorktreeChangesFileList } from './DeleteWorktreeChangesFileList'
import { DeleteWorktreeLocalFilesList } from './DeleteWorktreeLocalFilesHint'
import type {
  DeleteWorktreeChangeCheckState,
  DeleteWorktreeDirtyChangePreview
} from './delete-worktree-dirty-change-counts'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'

export type WorktreeUpstreamCheckState = 'checking' | 'known' | 'unknown'

export type WorktreeReviewRow = {
  worktree: Worktree
  identity: string
  isParent: boolean
  isDirectChild: boolean
  kept: boolean
  projectLabel: string | undefined
  changeCount: number | undefined
  checkState: DeleteWorktreeChangeCheckState | undefined
  preview: DeleteWorktreeDirtyChangePreview | undefined
  ignored: DeleteWorktreeLocalFilesState | undefined
  unsaved: readonly OpenFile[]
  unpushedCount: number
  upstreamState: WorktreeUpstreamCheckState | undefined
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
  const hasUncommitted = !row.kept && row.changeCount !== undefined
  const hasUnsaved = !row.kept && row.unsaved.length > 0
  const hasUnpushed = !row.kept && row.unpushedCount > 0
  const hasUnavailableGit = !row.kept && row.checkState === 'unavailable'
  const hasUnknownUpstream = !row.kept && row.upstreamState === 'unknown'
  const isChecking =
    !row.kept &&
    (row.checkState === 'checking' ||
      row.ignored?.status === 'checking' ||
      row.upstreamState === 'checking')

  const statusParts: string[] = []
  if (row.kept) {
    statusParts.push(t('worktree.delete.keptShort', 'Kept'))
  } else {
    const uncommittedText = formatUncommittedShort(row.changeCount ?? 0, row.changeCount === 0, t)
    if (uncommittedText) {
      statusParts.push(uncommittedText)
    }
    if (hasUnsaved) {
      statusParts.push(
        t('worktree.delete.loss.unsavedShort', '{{count}} unsaved', { count: row.unsaved.length })
      )
    }
    if (hasUnpushed) {
      statusParts.push(
        t('worktree.delete.loss.unpushedShort', '{{count}} unpushed', { count: row.unpushedCount })
      )
    } else if (hasUnknownUpstream) {
      statusParts.push(t('worktree.delete.upstreamUnknownShort', 'unpushed unknown'))
    }
    if (hasUnavailableGit) {
      statusParts.push(
        t('components.workspace.delete.changes.unavailable', 'Changes could not be checked')
      )
    }
    if (localOnlyCount > 0) {
      statusParts.push(
        localOnlyFiles?.complete === false
          ? t('components.workspace.delete.localOnlyFiles.shortPlus', '{{count}}+ local-only', {
              count: localOnlyCount
            })
          : t('components.workspace.delete.localOnlyFiles.short', '{{count}} local-only', {
              count: localOnlyCount
            })
      )
    } else if (localOnlyFiles && !localOnlyFiles.complete) {
      statusParts.push(
        t(
          'components.workspace.delete.localOnlyFiles.unchecked',
          'Local-only files could not be fully checked'
        )
      )
    } else if (row.ignored?.status === 'unsupported') {
      statusParts.push(
        t('components.workspace.delete.localOnlyFiles.unavailable', 'Local-only files not checked')
      )
    }
    if (isChecking) {
      statusParts.push(t('components.workspace.delete.changes.checkingShort', 'Checking…'))
    }
  }

  const rowStatus = statusParts.length > 0 ? statusParts.join(' · ') : null
  const statusToneClass = hasUncommitted
    ? 'font-medium text-destructive'
    : hasUnsaved || hasUnpushed || hasUnavailableGit
      ? 'font-medium text-status-warning-text'
      : 'text-muted-foreground'

  const hasFileList =
    (row.preview?.files.length ?? 0) > 0 ||
    row.unsaved.length > 0 ||
    row.unpushedCount > 0 ||
    localOnlyCount > 0
  const hasUncountedDirtyOnly = row.changeCount === 0 && (row.preview?.files.length ?? 0) === 0

  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-controls={isExpanded ? drawerId : undefined}
        onClick={onToggle}
        className={cn(
          'group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 py-1 text-left text-[13px] outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          row.kept && 'opacity-55'
        )}
      >
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
          <Icon className="size-4 text-muted-foreground" />
        </span>
        <span
          className="min-w-0 flex-1 truncate font-medium text-foreground"
          title={row.worktree.displayName}
        >
          {row.worktree.displayName}
        </span>
        {rowStatus ? (
          <span
            className={cn('max-w-[55%] shrink text-right text-xs leading-snug', statusToneClass)}
            title={rowStatus}
          >
            {rowStatus}
          </span>
        ) : null}
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none',
            isExpanded && 'rotate-90 text-foreground'
          )}
        />
      </button>

      {isExpanded ? (
        <div id={drawerId} className="min-w-0 space-y-1.5 pb-2.5 pl-6 pt-0.5 text-xs">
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
              {row.unpushedCount > 0 ? (
                <p className="font-mono text-xs text-status-warning-text">
                  ↑{' '}
                  {t('worktree.delete.unpushedCommitsLine', '{{count}} unpushed commits', {
                    count: row.unpushedCount,
                    defaultValue_one: '{{count}} unpushed commit'
                  })}
                </p>
              ) : hasUnknownUpstream ? (
                <p className="text-muted-foreground">
                  {t(
                    'worktree.delete.upstreamUnknownDetail',
                    'Unpushed commits could not be checked'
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
              !hasUnknownUpstream &&
              !(localOnlyFiles && !localOnlyFiles.complete) &&
              row.ignored?.status !== 'unsupported' ? (
                <p className="text-muted-foreground">
                  {isChecking
                    ? t('components.workspace.delete.changes.checking', 'Checking for changes…')
                    : t('components.workspace.delete.changes.none', 'No uncommitted changes')}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </li>
  )
}
