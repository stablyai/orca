import React from 'react'
import { ChevronDown, ExternalLink, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskProvider } from '../../../../../shared/work-items/task-providers'
import type { BotTasksStatusCounts } from './bot-tasks-filtering'

const TRACKERS: readonly { id: TaskProvider; label: string }[] = [
  { id: 'github', label: 'GitHub' },
  { id: 'linear', label: 'Linear' },
  { id: 'jira', label: 'Jira' },
  { id: 'gitlab', label: 'GitLab' }
]

export function BotTasksHeader({
  counts,
  hasBots,
  onNewTask,
  onOpenTracker
}: {
  counts: BotTasksStatusCounts
  hasBots: boolean
  onNewTask: () => void
  onOpenTracker: (provider: TaskProvider) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border/60 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <h1 className="text-[15px] font-semibold tracking-tight text-foreground">
          {t('botTasks.title', 'Tasks')}
        </h1>
        <div className="hidden items-center gap-2 text-xs text-muted-foreground sm:flex">
          {counts.needs_you > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 font-medium tabular-nums text-amber-700 dark:text-amber-300">
              {t('botTasks.summary.needsYou', '{{count}} need you', { count: counts.needs_you })}
            </span>
          ) : null}
          <span className="tabular-nums">
            {t('botTasks.summary.inProgress', '{{count}} in progress', { count: counts.working })}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              data-testid="bot-tasks-trackers-trigger"
            >
              <span>{t('botTasks.trackers.menu', 'Trackers')}</span>
              <ChevronDown className="size-3" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[160px]">
            <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
              {t('botTasks.trackers.label', 'External trackers')}
            </DropdownMenuLabel>
            {TRACKERS.map((tracker) => (
              <DropdownMenuItem
                key={tracker.id}
                onSelect={() => onOpenTracker(tracker.id)}
                className="gap-2 text-xs"
              >
                <ExternalLink className="size-3.5 text-muted-foreground" aria-hidden />
                <span>{tracker.label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          type="button"
          size="sm"
          className="h-7 gap-1.5 px-2.5 text-xs"
          onClick={onNewTask}
          disabled={!hasBots}
          data-testid="bot-tasks-new-button"
        >
          <Plus className="size-3.5" aria-hidden />
          <span>{t('botTasks.newTask', 'New task')}</span>
        </Button>
      </div>
    </header>
  )
}
