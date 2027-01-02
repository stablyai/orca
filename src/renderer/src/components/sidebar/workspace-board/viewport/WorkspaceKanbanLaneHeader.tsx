import { Lock, Plus } from 'lucide-react'
import type { WorkspaceStatusDefinition } from '#shared/worktree/types'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'

/** A lane's name and card count, a lock when another host owns the status, and its + button. */
export function WorkspaceKanbanLaneHeader({
  status,
  label,
  count,
  createTooltip,
  onCreateWorktree
}: {
  status: WorkspaceStatusDefinition
  label: string
  /** "shown / all" while a search hides cards. */
  count: string | number
  createTooltip: string
  onCreateWorktree: (statusId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const meta = getWorkspaceStatusVisualMeta(status, t)
  const isHostManaged = useAppStoreKey(
    'workspaceStatuses',
    (statuses) => !statuses.some(({ id }) => id === status.id)
  )
  const hostManagedLabel = t(
    'auto.components.sidebar.WorkspaceKanbanStatusLane.hostManagedReadOnly',
    'Read-only here. Edit this status on the paired host.'
  )
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/70 py-0 pl-3 pr-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <meta.icon className={cn('size-3.5 shrink-0', meta.tone)} />
        <div className="min-w-0 truncate text-[12px] font-semibold text-foreground" title={label}>
          {label}
        </div>
        <div className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-medium leading-none text-muted-foreground">
          {count}
        </div>
      </div>
      {isHostManaged ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              role="img"
              aria-label={hostManagedLabel}
              tabIndex={0}
              className="shrink-0 rounded-sm text-muted-foreground focus-visible:outline-1 focus-visible:outline-ring"
            >
              <Lock aria-hidden="true" className="size-3.5" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {hostManagedLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-6 text-muted-foreground"
            aria-label={createTooltip}
            onClick={() => onCreateWorktree(status.id)}
          >
            <Plus className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {createTooltip}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
