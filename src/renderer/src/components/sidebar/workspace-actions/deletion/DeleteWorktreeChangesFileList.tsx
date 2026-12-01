// @protected-copy
import { memo, type JSX } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import { DeleteWorktreeRelativePath } from './delete-worktree-relative-path'
import type { DeleteWorktreeDirtyChangePreview } from './delete-worktree-dirty-change-counts'

export type DeleteWorktreeUnsavedFile = { id: string; relativePath?: string; filePath: string }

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
