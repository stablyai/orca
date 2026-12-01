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

export type WorktreeReviewRow = {
  worktree: Worktree
  identity: string
  isParent: boolean
  kept: boolean
  projectLabel: string | undefined
  changeCount: number | undefined
  checkState: DeleteWorktreeChangeCheckState | undefined
  preview: DeleteWorktreeDirtyChangePreview | undefined
  ignored: DeleteWorktreeLocalFilesState | undefined
  unsaved: readonly OpenFile[]
  unpushedCount: number
}

export function formatRealLossParts(
  {
    changeCount,
    hasUncountedDirty,
    unsavedCount,
    unpushedCount
  }: {
    changeCount: number
    hasUncountedDirty: boolean
    unsavedCount: number
    unpushedCount: number
  },
  t: Translate
): string | null {
  const parts: string[] = []
  if (changeCount > 0 && hasUncountedDirty) {
    parts.push(
      t('worktree.delete.loss.uncommittedPlusShort', '{{count}}+ uncommitted', {
        count: changeCount
      })
    )
  } else if (changeCount > 0) {
    parts.push(
      t('worktree.delete.loss.uncommittedShort', '{{count}} uncommitted', { count: changeCount })
    )
  } else if (hasUncountedDirty) {
    parts.push(t('worktree.delete.loss.uncountedShort', 'Uncommitted'))
  }
  if (unsavedCount > 0) {
    parts.push(t('worktree.delete.loss.unsavedShort', '{{count}} unsaved', { count: unsavedCount }))
  }
  if (unpushedCount > 0) {
    parts.push(
      t('worktree.delete.loss.unpushedShort', '{{count}} unpushed', { count: unpushedCount })
    )
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

function rowHasRealLoss(row: WorktreeReviewRow): boolean {
  return (
    !row.kept && (row.changeCount !== undefined || row.unsaved.length > 0 || row.unpushedCount > 0)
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
  const Icon = row.isParent ? Folder : Workflow
  const rowRealLoss = row.kept
    ? null
    : formatRealLossParts(
        {
          changeCount: row.changeCount ?? 0,
          hasUncountedDirty: row.changeCount === 0,
          unsavedCount: row.unsaved.length,
          unpushedCount: row.unpushedCount
        },
        t
      )
  const localOnlyFiles = row.ignored?.status === 'complete' ? row.ignored.files : undefined
  const localOnlyCount = localOnlyFiles?.count ?? 0
  const rowStatus = row.kept
    ? t('worktree.delete.keptShort', 'Kept')
    : rowRealLoss
      ? rowRealLoss
      : row.checkState === 'unavailable'
        ? t('components.workspace.delete.changes.unavailable', 'Changes could not be checked')
        : localOnlyCount > 0
          ? localOnlyFiles?.complete === false
            ? t('components.workspace.delete.localOnlyFiles.shortPlus', '{{count}}+ local-only', {
                count: localOnlyCount
              })
            : t('components.workspace.delete.localOnlyFiles.short', '{{count}} local-only', {
                count: localOnlyCount
              })
          : row.checkState === 'checking' || row.ignored?.status === 'checking'
            ? t('components.workspace.delete.changes.checkingShort', 'Checking…')
            : null
  const isRiskyRow = rowHasRealLoss(row) || (!row.kept && row.checkState === 'unavailable')
  const hasFileList =
    (row.preview?.files.length ?? 0) > 0 ||
    row.unsaved.length > 0 ||
    row.unpushedCount > 0 ||
    localOnlyCount > 0

  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={onToggle}
        className={cn(
          'group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 text-left text-[13px] outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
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
            className={cn(
              'shrink-0 whitespace-nowrap text-xs',
              isRiskyRow ? 'font-medium text-destructive' : 'text-muted-foreground'
            )}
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
                ? t('worktree.delete.childrenPreservedShort', 'Will become a top-level workspace.')
                : t(
                    'auto.components.sidebar.DeleteWorktreeDialog.gitBlocksMainWorktree',
                    'Git does not allow removing the main worktree.'
                  )}
            </p>
          ) : (
            <>
              {row.unpushedCount > 0 ? (
                <p className="font-mono text-xs text-destructive">
                  ↑{' '}
                  {t('worktree.delete.unpushedCommitsLine', '{{count}} unpushed commits', {
                    count: row.unpushedCount,
                    defaultValue_one: '{{count}} unpushed commit'
                  })}
                </p>
              ) : null}
              {(row.preview?.files.length ?? 0) > 0 || row.unsaved.length > 0 ? (
                <DeleteWorktreeChangesFileList preview={row.preview} unsavedFiles={row.unsaved} />
              ) : null}
              {row.checkState === 'unavailable' ? (
                <p className="text-destructive">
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
              row.checkState !== 'unavailable' &&
              !(localOnlyFiles && !localOnlyFiles.complete) &&
              row.ignored?.status !== 'unsupported' ? (
                <p className="text-muted-foreground">
                  {row.checkState === 'checking'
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
