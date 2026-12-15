import React from 'react'
import { FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  AutomationQueueFlow,
  AutomationQueueFlowStep,
  AutomationQueueItem
} from '../../../../../shared/automations/queue/automation-queue-types'
import { formatQueueClock, formatQueueElapsed } from './automation-queue-time'
import { AutomationQueueSectionHeading } from './AutomationQueueSectionHeading'

const STEP_BAR_CLASS: Record<AutomationQueueFlowStep['state'], string> = {
  done: 'bg-workspace-status-review',
  current: 'bg-workspace-status-progress',
  todo: 'bg-secondary'
}

function FlowStepBar({ steps }: { steps: AutomationQueueFlowStep[] }): React.JSX.Element | null {
  const t = useTranslate()
  if (steps.length === 0) {
    return null
  }
  return (
    <ol
      aria-label={t('automations.queue.flowSteps', 'Flow steps')}
      className="grid gap-1.5"
      style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
    >
      {steps.map((step) => (
        <li
          key={step.nodeId}
          className="flex min-w-0 flex-col gap-1"
          aria-current={step.state === 'current' ? 'step' : undefined}
        >
          <span aria-hidden="true" className={cn('h-1 rounded-full', STEP_BAR_CLASS[step.state])} />
          <span
            className={cn(
              'truncate text-xs',
              step.state === 'current' ? 'font-semibold text-foreground' : 'text-muted-foreground'
            )}
          >
            {step.title}
          </span>
        </li>
      ))}
    </ol>
  )
}

function RunningFlowCard({
  flow,
  now,
  onViewFlow,
  onOpenWorkspace
}: {
  flow: AutomationQueueFlow
  now: number
  onViewFlow: () => void
  onOpenWorkspace: (worktreeId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const worktreeId = flow.worktreeId
  return (
    <article className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-1.5 size-2 shrink-0 rounded-full bg-workspace-status-progress"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 font-mono text-xs font-semibold">{flow.label}</span>
            <span className="truncate text-sm font-medium">{flow.title}</span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            {flow.repoName ? <span>{flow.repoName}</span> : null}
            <span>
              {t('automations.queue.startedAt', 'Started {{time}} · {{elapsed}}', {
                time: formatQueueClock(flow.startedAt, intlLocale),
                elapsed: formatQueueElapsed(now - flow.startedAt, intlLocale)
              })}
            </span>
            {flow.workspacePath ? (
              <span className="min-w-0 truncate font-mono">{flow.workspacePath}</span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {flow.kind === 'harness' ? (
            <Button type="button" variant="link" size="xs" onClick={onViewFlow}>
              {t('automations.queue.viewFlow', 'View flow')}
            </Button>
          ) : null}
          {worktreeId ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => onOpenWorkspace(worktreeId)}
            >
              <FolderOpen />
              {t('automations.queue.openWorkspace', 'Open workspace')}
            </Button>
          ) : null}
        </div>
      </div>
      <FlowStepBar steps={flow.steps} />
    </article>
  )
}

export function AutomationQueueRunning({
  running,
  limit,
  upNext,
  now,
  onViewFlow,
  onOpenWorkspace
}: {
  running: AutomationQueueFlow[]
  limit: number | null
  upNext: AutomationQueueItem[]
  now: number
  onViewFlow: (flow: AutomationQueueFlow) => void
  onOpenWorkspace: (worktreeId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const freeSlots = limit === null ? 0 : Math.max(0, limit - running.length)
  return (
    <section aria-labelledby="automation-queue-running" className="flex flex-col gap-2">
      <AutomationQueueSectionHeading
        id="automation-queue-running"
        title={t('automations.queue.running', 'Running')}
        caption={
          limit === null
            ? t('automations.queue.runningCount', '{{count}} running', { count: running.length })
            : t('automations.queue.runningOfLimit', '{{count}} of {{limit}}', {
                count: running.length,
                limit
              })
        }
      />
      {running.length === 0 && freeSlots === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
          {t('automations.queue.nothingRunning', 'No flows are running.')}
        </p>
      ) : null}
      {running.map((flow) => (
        <RunningFlowCard
          key={flow.id}
          flow={flow}
          now={now}
          onViewFlow={() => onViewFlow(flow)}
          onOpenWorkspace={onOpenWorkspace}
        />
      ))}
      {Array.from({ length: freeSlots }, (_, index) => {
        const next = upNext[index]
        return (
          <div
            key={`free-${index}`}
            className="flex items-center gap-3 rounded-xl border border-dashed border-border px-4 py-3 text-xs text-muted-foreground"
          >
            <span
              aria-hidden="true"
              className="size-2 rounded-full border border-muted-foreground"
            />
            <span className="font-medium">{t('automations.queue.freeSlot', 'Free slot')}</span>
            <span>
              {next
                ? t('automations.queue.freeSlotNext', '{{label}} can start at the next check', {
                    label: next.label
                  })
                : t('automations.queue.freeSlotEmpty', 'Nothing queued for it')}
            </span>
          </div>
        )
      })}
    </section>
  )
}
