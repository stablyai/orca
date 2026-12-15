import React from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  AutomationQueueFlow,
  AutomationQueueItem
} from '../../../../../shared/automations/queue/automation-queue-types'
import { AutomationQueueSectionHeading } from './AutomationQueueSectionHeading'

const ROW = 'flex min-w-0 items-center gap-3 px-4 py-2 hover:bg-accent'

function RowIconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function AutomationQueueUpNext({
  items,
  addControl,
  onMove,
  onRemove
}: {
  items: AutomationQueueItem[]
  addControl: React.ReactNode
  onMove: (itemId: string, index: number) => void
  onRemove: (itemId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section aria-labelledby="automation-queue-next" className="flex flex-col gap-2">
      <AutomationQueueSectionHeading
        id="automation-queue-next"
        title={t('automations.queue.upNext', 'Up next')}
        caption={t(
          'automations.queue.upNextCaption',
          '{{count}} · in this order, as slots free up',
          {
            count: items.length
          }
        )}
      >
        {addControl}
      </AutomationQueueSectionHeading>
      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
          {t(
            'automations.queue.emptyQueue',
            'The queue is empty. Add a ticket, or let the prompt run `topo automations queue next` to take work.'
          )}
        </p>
      ) : (
        <ol className="overflow-hidden rounded-xl border border-border bg-card">
          {items.map((item, index) => (
            <li key={item.id} className={ROW} aria-label={item.label}>
              <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {index + 1}
              </span>
              <span className="w-20 shrink-0 truncate font-mono text-xs font-semibold">
                {item.label}
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm">{item.title ?? item.label}</span>
                {item.note ? (
                  <span className="truncate text-xs text-muted-foreground">{item.note}</span>
                ) : null}
              </div>
              {item.repo ? (
                <span className="hidden shrink-0 text-xs text-muted-foreground md:inline">
                  {item.repo}
                </span>
              ) : null}
              <Badge variant={item.source === 'resume' ? 'secondary' : 'outline'}>
                {item.source === 'resume'
                  ? t('automations.queue.sourceResume', 'Resume')
                  : t('automations.queue.sourceTodo', 'To do')}
              </Badge>
              <div className="flex shrink-0 items-center">
                <RowIconButton
                  label={t('automations.queue.moveUp', 'Move up')}
                  disabled={index === 0}
                  onClick={() => onMove(item.id, index - 1)}
                >
                  <ChevronUp />
                </RowIconButton>
                <RowIconButton
                  label={t('automations.queue.moveDown', 'Move down')}
                  disabled={index === items.length - 1}
                  onClick={() => onMove(item.id, index + 1)}
                >
                  <ChevronDown />
                </RowIconButton>
                <RowIconButton
                  label={t('automations.queue.remove', 'Remove from queue')}
                  onClick={() => onRemove(item.id)}
                >
                  <X />
                </RowIconButton>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

const OUTCOME_DOT: Record<AutomationQueueFlow['status'], string> = {
  completed: 'bg-workspace-status-done',
  failed: 'bg-destructive',
  stopped: 'bg-muted-foreground',
  running: 'bg-workspace-status-progress',
  waiting: 'bg-workspace-status-progress'
}

export function AutomationQueueFinished({
  flows,
  onViewFlow
}: {
  flows: AutomationQueueFlow[]
  onViewFlow: (flow: AutomationQueueFlow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const outcome: Record<AutomationQueueFlow['status'], string> = {
    completed: t('automations.queue.outcomeDone', 'Done'),
    failed: t('automations.queue.outcomeFailed', 'Failed'),
    stopped: t('automations.queue.outcomeStopped', 'Stopped'),
    running: t('automations.queue.outcomeRunning', 'Running'),
    waiting: t('automations.queue.outcomeWaiting', 'Waiting')
  }
  return (
    <section aria-labelledby="automation-queue-finished" className="flex flex-col gap-2">
      <AutomationQueueSectionHeading
        id="automation-queue-finished"
        title={t('automations.queue.finished', 'Finished')}
        caption={t('automations.queue.lastSevenDays', 'Last 7 days')}
      />
      {flows.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">
          {t('automations.queue.noneFinished', 'No flows finished in the last 7 days.')}
        </p>
      ) : (
        <ul className="overflow-hidden rounded-xl border border-border bg-card">
          {flows.map((flow) => (
            <li key={flow.id} className={ROW}>
              <span className="flex w-20 shrink-0 items-center gap-1.5 text-xs">
                <span
                  aria-hidden="true"
                  className={cn('size-2 rounded-full', OUTCOME_DOT[flow.status])}
                />
                {outcome[flow.status]}
              </span>
              <span className="w-20 shrink-0 truncate font-mono text-xs font-semibold">
                {flow.label}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm">{flow.title}</span>
              {flow.repoName ? (
                <span className="hidden shrink-0 text-xs text-muted-foreground md:inline">
                  {flow.repoName}
                </span>
              ) : null}
              <Button type="button" variant="link" size="xs" onClick={() => onViewFlow(flow)}>
                {t('automations.queue.viewFlow', 'View flow')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
