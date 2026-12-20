import type { NotionTask } from '../../../../../shared/notion/notion-tasks'
import { formatRelativeTime } from '../task-page-source-context'
import { cn } from '@/lib/class-names'

export function NotionTaskStatus({ task }: { task: NotionTask }): React.JSX.Element | null {
  if (!task.status) {
    return null
  }
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border border-border/60 bg-background px-2 py-0.5 text-2xs',
        task.bucket === 'done' ? 'text-muted-foreground' : 'text-foreground'
      )}
    >
      {task.status}
    </span>
  )
}

export function notionTaskMetaLine(task: NotionTask): string {
  return [
    task.assignees.join(', '),
    task.priority,
    task.lastEditedTime ? formatRelativeTime(task.lastEditedTime) : null
  ]
    .filter(Boolean)
    .join(' · ')
}
