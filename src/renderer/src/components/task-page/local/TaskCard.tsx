import { ArrowRight, MoreHorizontal } from 'lucide-react'
import {
  LOCAL_TASK_STATUSES,
  type LocalTask,
  type LocalTaskStatus
} from '../../../../../shared/work-items/local-task'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { localTaskStatusLabel } from './local-task-status-labels'

export function LocalTaskCard({
  task,
  onEdit,
  onMove,
  onDelete,
  onStartWorkspace
}: {
  task: LocalTask
  onEdit: () => void
  onMove: (status: LocalTaskStatus) => void
  onDelete: () => void
  onStartWorkspace: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <article
      data-local-task-id={task.id}
      className="rounded-md border border-border/50 bg-background px-3 py-2"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <h3 className="min-w-0 pt-0.5 text-[13px] font-medium leading-snug break-words text-foreground">
          {task.title}
        </h3>
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t(
                  'auto.components.TaskPage.ff90d0abc7',
                  'Start workspace from {{value0}}',
                  { value0: task.title }
                )}
                onClick={onStartWorkspace}
              >
                <ArrowRight className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('auto.components.TaskPage.7d08e8be0f', 'Start')}
            </TooltipContent>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t(
                  'auto.components.TaskPage.localTaskActions',
                  'Actions for {{title}}',
                  { title: task.title }
                )}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onEdit}>
                {t('auto.components.TaskPage.localEdit', 'Edit')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {LOCAL_TASK_STATUSES.filter((status) => status !== task.status).map((status) => (
                <DropdownMenuItem key={status} onSelect={() => onMove(status)}>
                  {t('auto.components.TaskPage.localMoveTo', 'Move to {{status}}', {
                    status: localTaskStatusLabel(status, t)
                  })}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                {t('auto.components.TaskPage.localDelete', 'Delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {task.description ? (
        <p className="mt-1 line-clamp-3 text-xs break-words whitespace-pre-line text-muted-foreground">
          {task.description}
        </p>
      ) : null}
    </article>
  )
}
