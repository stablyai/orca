// @protected-copy
import { memo, type JSX } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import { DeleteWorktreeRelativePath } from './delete-worktree-relative-path'
import type { DeleteWorktreeDirtyChangePreview } from './delete-worktree-dirty-change-counts'

export type DeleteWorktreeUnsavedFile = { id: string; relativePath?: string; filePath: string }

/** One consequence sentence, leaving out loss categories absent from the scan results. */
export function deleteWorktreeLossLine(
  changeCount: number | undefined,
  unsavedFileCount: number,
  t: Translate = translate,
  hasIgnoredFiles = false
): string | null {
  const changes =
    changeCount === undefined
      ? null
      : changeCount > 0
        ? t('worktree.delete.loss.changes', '{{count}} uncommitted changes', {
            count: changeCount,
            defaultValue_one: '{{count}} uncommitted change'
          })
        : // A dirty worktree whose files were not counted still loses its changes.
          t('worktree.delete.loss.uncountedChanges', 'Uncommitted changes')
  const files =
    unsavedFileCount > 0
      ? t('worktree.delete.loss.unsavedFiles', '{{count}} unsaved files', {
          count: unsavedFileCount,
          defaultValue_one: '{{count}} unsaved file'
        })
      : null
  if (hasIgnoredFiles) {
    if (changes && files) {
      return t(
        'worktree.delete.loss.allLocalOnly',
        '{{changes}}, {{files}} and local-only files will be lost',
        { changes, files }
      )
    }
    const what = changes ?? files
    return what
      ? t('worktree.delete.loss.withLocalOnly', '{{what}} and local-only files will be lost', {
          what
        })
      : t('worktree.delete.loss.localOnlyOnly', 'Local-only files will be deleted')
  }
  if (changes && files) {
    return t('worktree.delete.loss.both', '{{changes}} and {{files}} will be lost', {
      changes,
      files
    })
  }
  const only = changes ?? files
  return only ? t('worktree.delete.loss.one', '{{what}} will be lost', { what: only }) : null
}

/** Unsaved editor text is discarded even when the folder on disk is kept, so every summary says so. */
export function deleteWorktreeUnsavedLossText(
  unsavedFileCount: number,
  t: Translate = translate
): string | null {
  return deleteWorktreeLossLine(undefined, unsavedFileCount, t)
}

/** Memoized so status, scan and focus updates of the line never rebuild a long list. */
export const DeleteWorktreeChangesFileList = memo(function DeleteWorktreeChangesFileList({
  preview,
  unsavedFiles
}: {
  preview: DeleteWorktreeDirtyChangePreview | undefined
  unsavedFiles: readonly DeleteWorktreeUnsavedFile[]
}): JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ul className="min-w-0 space-y-1 font-mono text-xs leading-[18px]">
        {(preview?.files ?? []).map((file) => (
          <li key={file.path} className="flex min-w-0 items-baseline gap-2">
            <span
              className="w-3.5 shrink-0 text-center font-semibold"
              style={{ color: STATUS_COLORS[file.status] }}
              aria-label={file.status}
            >
              {STATUS_LABELS[file.status]}
            </span>
            <span className="min-w-0 flex-1 wrap-anywhere text-foreground">
              <DeleteWorktreeRelativePath path={file.path} />
              {file.hasUnresolvedConflict ? (
                <span className="ml-2 font-sans text-destructive">
                  {t(
                    'auto.components.sidebar.DeleteWorktreeDirtyChangeHint.unresolvedConflict',
                    'Unresolved conflict'
                  )}
                </span>
              ) : null}
            </span>
          </li>
        ))}
        {unsavedFiles.map((file) => (
          <li key={file.id} className="flex min-w-0 items-baseline gap-2">
            <span
              className="w-3.5 shrink-0 text-center font-semibold text-status-warning-text"
              aria-hidden="true"
            >
              •
            </span>
            <span className="min-w-0 flex-1 wrap-anywhere text-foreground" title={file.filePath}>
              <DeleteWorktreeRelativePath path={file.relativePath || file.filePath} />{' '}
              <span className="font-sans text-muted-foreground">
                {t('worktree.delete.unsavedSuffix', '(unsaved)')}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {preview && preview.remainingPathCount > 0 ? (
        <p className="mt-1.5 border-t border-border/50 pt-1 font-sans text-2xs text-muted-foreground">
          {t(
            'auto.components.sidebar.DeleteWorktreeDirtyChangeHint.moreLoadedPaths',
            'and {{count}} more loaded paths',
            {
              count: preview.remainingPathCount,
              defaultValue_one: 'and {{count}} more loaded path'
            }
          )}
        </p>
      ) : null}
    </>
  )
})
