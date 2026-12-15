import React from 'react'
import { Clock, Minus, Pencil, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  AUTOMATION_QUEUE_STEPPER_MAX,
  MIN_AUTOMATION_PARALLEL_RUNS
} from '../../../../../shared/automations/queue/automation-queue-types'
import { formatQueueClock } from './automation-queue-time'

export function AutomationQueueSourceCard({
  name,
  hostLabel,
  scheduleLabel,
  parallel,
  parallelPending,
  onParallelChange,
  nextRunAt,
  nextLabels,
  waitingOn,
  onEditAutomation
}: {
  name: string
  hostLabel: string | null
  scheduleLabel: string
  /** The saved limit; null runs every scheduled check regardless of active flows. */
  parallel: number | null
  parallelPending: boolean
  onParallelChange: (next: number) => void
  nextRunAt: number
  /** Labels the free slots take at the next check. */
  nextLabels: string[]
  /** Label of the flow the next check waits on when no slot is free. */
  waitingOn: string | null
  onEditAutomation: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const value = parallel ?? MIN_AUTOMATION_PARALLEL_RUNS
  const at = formatQueueClock(nextRunAt, intlLocale)
  const nextCheck =
    nextLabels.length > 0
      ? t('automations.queue.nextCheckStarts', 'Next check {{time}} · starts {{labels}}', {
          time: at,
          labels: nextLabels.join(', ')
        })
      : waitingOn
        ? t('automations.queue.nextCheckWaits', 'Next check {{time}} · waits for {{label}}', {
            time: at,
            label: waitingOn
          })
        : t('automations.queue.nextCheck', 'Next check {{time}}', { time: at })
  return (
    <section
      aria-label={t('automations.queue.sourceLabel', 'Queue source')}
      className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-4 py-3"
    >
      <div className="flex min-w-0 flex-1 basis-72 flex-col">
        <span className="truncate text-sm font-semibold">{name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {[hostLabel, scheduleLabel].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <span id="automation-queue-parallel" className="text-xs text-muted-foreground">
            {t('automations.queue.parallelFlows', 'Parallel flows')}
          </span>
          <div
            role="group"
            aria-labelledby="automation-queue-parallel"
            className="flex items-center rounded-md border border-border"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('automations.queue.fewerFlows', 'Fewer parallel flows')}
              disabled={parallelPending || value <= MIN_AUTOMATION_PARALLEL_RUNS}
              onClick={() => onParallelChange(value - 1)}
            >
              <Minus />
            </Button>
            <output
              aria-live="polite"
              className="w-6 text-center text-sm font-semibold tabular-nums"
            >
              {value}
            </output>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('automations.queue.moreFlows', 'More parallel flows')}
              disabled={parallelPending || value >= AUTOMATION_QUEUE_STEPPER_MAX}
              onClick={() => onParallelChange(value + 1)}
            >
              <Plus />
            </Button>
          </div>
        </div>
        <span
          className={cn(
            'text-xs',
            value > 1 ? 'text-status-warning-text' : 'text-muted-foreground'
          )}
        >
          {parallel === null
            ? t(
                'automations.queue.noLimitHint',
                'No limit yet: every check starts a run, even while others are running'
              )
            : value > 1
              ? t(
                  'automations.queue.parallelWarning',
                  'Each flow can use 2–3 GB of memory; several at once can exhaust a small host'
                )
              : t('automations.queue.parallelSafe', 'One flow at a time')}
        </span>
      </div>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Clock className="size-3.5" />
        <span>{nextCheck}</span>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onEditAutomation}>
        <Pencil />
        {t('automations.queue.editAutomation', 'Edit automation')}
      </Button>
    </section>
  )
}
