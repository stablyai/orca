import type { JSX } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { useRemovalUnsavedFiles } from './use-removal-unsaved-files'
import type { RemovalUnsavedFile } from './other-window-unsaved-files'
import { moreUnsavedFilesLabel } from '@/lib/editor/unsaved-files/unsaved-file-name-list'
import { discardedUnsavedFilesLabel } from './removal-unsaved-files'
import { useTranslate } from '@/i18n/use-translate'
import { visibleWithOverflow } from '../../../../../../shared/list-overflow'

const MAX_LISTED_FILES = 5

/** Memoize targets so the removal notice observes a stable set of affected editor files. */
export function RemovalUnsavedFilesNotice({
  targets,
  enabled
}: {
  targets: readonly WorktreePurgeTarget[]
  enabled: boolean
}): JSX.Element | null {
  return <RemovalUnsavedFilesWarning files={useRemovalUnsavedFiles(targets, enabled)} />
}

export function RemovalUnsavedFilesWarning({
  files,
  warningId
}: {
  files: readonly RemovalUnsavedFile[]
  /** Names the warning without its file list, for a dialog's description. */
  warningId?: string
}): JSX.Element | null {
  const t = useTranslate()
  if (files.length === 0) {
    return null
  }
  const { visible, hiddenCount: hidden } = visibleWithOverflow(files, MAX_LISTED_FILES)
  return (
    <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p id={warningId}>{discardedUnsavedFilesLabel(files.length, t)}</p>
          <ul className="mt-1 min-w-0 space-y-0.5">
            {visible.map((file) => (
              <li key={file.id} className="truncate text-foreground" title={file.filePath}>
                {file.relativePath || file.filePath}
              </li>
            ))}
            {hidden > 0 && <li>{moreUnsavedFilesLabel(hidden, t)}</li>}
          </ul>
        </div>
      </div>
    </div>
  )
}
