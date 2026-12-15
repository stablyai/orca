import React from 'react'
import { FolderOpen, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { tuiAgentDisplayName } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type {
  AutomationQueueFlow,
  AutomationQueueFlowStep
} from '../../../../../shared/automations/queue/automation-queue-types'
import { formatQueueClock, formatQueueElapsed } from './automation-queue-time'

const STEP_MARK: Record<AutomationQueueFlowStep['state'], string> = {
  done: 'size-3 bg-workspace-status-review',
  current: 'size-3 bg-workspace-status-progress ring-3 ring-secondary',
  todo: 'size-2.5 border border-muted-foreground'
}

function DetailRow({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-xs text-muted-foreground">{term}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </>
  )
}

export function AutomationQueueFlowSheet({
  flow,
  now,
  onOpenChange,
  onOpenWorkspace,
  onStopFlow
}: {
  flow: AutomationQueueFlow | null
  now: number
  onOpenChange: (open: boolean) => void
  onOpenWorkspace: (worktreeId: string) => void
  onStopFlow: (flowId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const live = flow?.status === 'running' || flow?.status === 'waiting'
  const worktreeId = flow?.worktreeId ?? null
  return (
    <Sheet open={flow !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
        {flow ? (
          <>
            <div className="border-b border-border pr-8">
              <SheetHeader>
                <SheetDescription>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'mr-1.5 inline-block size-2 rounded-full',
                      live ? 'bg-workspace-status-progress' : 'bg-workspace-status-done'
                    )}
                  />
                  <span className="font-medium text-foreground">
                    {live
                      ? t('automations.queue.outcomeRunning', 'Running')
                      : t('automations.queue.flowEnded', 'Ended')}
                  </span>
                  {' · '}
                  {formatQueueElapsed((flow.endedAt ?? now) - flow.startedAt, intlLocale)}
                  {flow.repoName ? ` · ${flow.repoName}` : ''}
                </SheetDescription>
                <SheetTitle>
                  <span className="mr-2 font-mono text-sm">{flow.label}</span>
                  {flow.title}
                </SheetTitle>
              </SheetHeader>
            </div>
            <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
              <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2">
                <DetailRow term={t('automations.queue.flow', 'Flow')}>{flow.flowName}</DetailRow>
                {flow.workspacePath ? (
                  <DetailRow term={t('automations.queue.workspace', 'Workspace')}>
                    <span className="font-mono text-xs">{flow.workspacePath}</span>
                  </DetailRow>
                ) : null}
                <DetailRow term={t('automations.queue.started', 'Started')}>
                  {formatQueueClock(flow.startedAt, intlLocale)}
                </DetailRow>
                {flow.agent ? (
                  <DetailRow term={t('automations.queue.agent', 'Agent')}>
                    {tuiAgentDisplayName(flow.agent) ?? flow.agent}
                  </DetailRow>
                ) : null}
              </dl>
              {flow.steps.length > 0 ? (
                <section aria-labelledby="automation-queue-steps" className="flex flex-col gap-2">
                  <h3
                    id="automation-queue-steps"
                    className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase"
                  >
                    {t('automations.queue.steps', 'Steps')}
                  </h3>
                  <ol className="flex flex-col gap-2.5">
                    {flow.steps.map((step) => (
                      <li key={step.nodeId} className="flex items-start gap-3">
                        <span className="flex size-4 shrink-0 items-center justify-center">
                          <span
                            aria-hidden="true"
                            className={cn('rounded-full', STEP_MARK[step.state])}
                          />
                        </span>
                        <span
                          className={cn(
                            'min-w-0 flex-1 text-sm',
                            step.state === 'current' && 'font-semibold',
                            step.state === 'todo' && 'text-muted-foreground'
                          )}
                        >
                          {step.title}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {step.startedAt ? formatQueueClock(step.startedAt, intlLocale) : ''}
                        </span>
                      </li>
                    ))}
                  </ol>
                </section>
              ) : null}
              {flow.activity.length > 0 || flow.error ? (
                <section
                  aria-labelledby="automation-queue-activity"
                  className="flex flex-col gap-2"
                >
                  <h3
                    id="automation-queue-activity"
                    className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase"
                  >
                    {t('automations.queue.activity', 'Latest agent activity')}
                  </h3>
                  <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 p-3 text-xs">
                    {flow.activity.length > 0 ? (
                      <p className="whitespace-pre-line">{flow.activity.join('\n')}</p>
                    ) : null}
                    {flow.error ? <span className="text-destructive">{flow.error}</span> : null}
                  </div>
                </section>
              ) : null}
            </div>
            <footer className="flex items-center gap-2 border-t border-border p-4">
              {worktreeId ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenWorkspace(worktreeId)}
                >
                  <FolderOpen />
                  {t('automations.queue.openWorkspace', 'Open workspace')}
                </Button>
              ) : null}
              {live && flow.kind === 'harness' ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="ml-auto"
                  onClick={() => onStopFlow(flow.id)}
                >
                  <Square />
                  {t('automations.queue.stopFlow', 'Stop flow')}
                </Button>
              ) : null}
            </footer>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
