import React from 'react'
import { Folder, GitBranch, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import type { DeletedWorkspaceEntry } from '../../../../../../shared/workspace/deleted-workspaces'

type RecentlyDeletedWorkspaceRowProps = {
  entry: DeletedWorkspaceEntry
  now: number
  pendingAction: 'restore' | 'delete' | undefined
  emptying: boolean
  onRestore: (entry: DeletedWorkspaceEntry) => void
  onPermanentDelete: (entry: DeletedWorkspaceEntry) => void
}

export const RecentlyDeletedWorkspaceRow = React.memo(function RecentlyDeletedWorkspaceRow({
  entry,
  now,
  pendingAction,
  emptying,
  onRestore,
  onPermanentDelete
}: RecentlyDeletedWorkspaceRowProps): React.JSX.Element {
  const t = useTranslate()
  const isRowBusy = pendingAction !== undefined || emptying
  const shortBranch = !entry.isFolder ? entry.branch.replace(/^refs\/heads\//, '') : ''
  const metaParts = [
    entry.projectName,
    shortBranch && shortBranch !== entry.displayName ? shortBranch : '',
    formatUiRelativeTime(Math.min(0, entry.deletedAt - now))
  ].filter(Boolean)

  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-accent/50">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {entry.isFolder ? (
          <Folder className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <GitBranch className="size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{entry.displayName}</p>
          <p className="truncate text-xs text-muted-foreground">{metaParts.join(' · ')}</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={isRowBusy}
          onClick={() => onRestore(entry)}
        >
          {pendingAction === 'restore' ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : (
            <RotateCcw className="size-3.5" />
          )}
          {t('auto.components.sidebar.deletedWorkspaces.restore', 'Restore')}
        </Button>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={isRowBusy}
              aria-label={t(
                'auto.components.sidebar.deletedWorkspaces.deletePermanently',
                'Delete permanently'
              )}
              className="text-muted-foreground hover:text-destructive"
              onClick={() => onPermanentDelete(entry)}
            >
              {pendingAction === 'delete' ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.sidebar.deletedWorkspaces.deletePermanently', 'Delete permanently')}
          </TooltipContent>
        </Tooltip>
      </div>
    </li>
  )
})
