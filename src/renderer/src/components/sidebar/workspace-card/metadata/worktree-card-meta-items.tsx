import React from 'react'
import { AlertCircle, AlertTriangle } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { localizeWorktreeRemovalWarning } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import '../activity/worktree-card-empty-inputs'
import { conflictOperationLabel } from './worktree-conflict-label'
import { getDirectoryName } from '../controller/worktree-card-model'

export function WorktreeCardFolderPath({ path }: { path: string }): React.JSX.Element {
  return (
    <span
      className="-my-0.5 min-w-0 truncate font-mono text-[11px] leading-3.75 text-muted-foreground"
      title={path}
    >
      {getDirectoryName(path)}
    </span>
  )
}

export function WorktreeCardConflictBadge({
  operation
}: {
  operation: Parameters<typeof conflictOperationLabel>[0]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-2xs leading-none text-muted-foreground">
      <AlertCircle className="size-3 shrink-0 text-status-warning-text" aria-hidden="true" />
      <span>{conflictOperationLabel(operation, t)}</span>
    </span>
  )
}

export function WorktreeCardRemoteBranchConflict({
  remote,
  branchName
}: {
  remote: string
  branchName: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-0.5 flex items-start gap-1.5 text-2xs leading-snug text-muted-foreground">
      <AlertTriangle
        className="mt-[1px] size-3 shrink-0 text-status-warning-text"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        {t(
          'auto.components.sidebar.WorktreeCard.a88c92d0e3',
          '{{value0}}/{{value1}} already exists.',
          { value0: remote, value1: branchName }
        )}
      </span>
    </div>
  )
}

export function WorktreeCardDeleteFailed({ error }: { error: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className="mt-0.5 flex items-center gap-1.5 text-2xs leading-snug text-destructive"
          data-worktree-card-delete-failed=""
        >
          <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {t('auto.components.sidebar.WorktreeCard.deleteFailed', 'Delete failed')}
          </span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-72 break-words">
        {localizeWorktreeRemovalWarning(error, t)}
      </TooltipContent>
    </Tooltip>
  )
}
