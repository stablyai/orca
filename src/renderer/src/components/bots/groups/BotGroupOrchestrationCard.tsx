import { memo, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Loader2,
  Square,
  Workflow
} from 'lucide-react'
import {
  isOrchestrationRunActive,
  type BotGroupOrchestrationReasonCode,
  type BotGroupOrchestrationRun,
  type BotGroupOrchestrationTaskStatus
} from '#shared/bots/groups/bot-group'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

function orchestrationReasonText(
  code: BotGroupOrchestrationReasonCode,
  t: ReturnType<typeof useTranslate>
): string {
  switch (code) {
    case 'stoppedDuringPlanning':
      return t('bots.groups.orchestration.reason.stoppedDuringPlanning', 'Stopped during planning.')
    case 'planningFailed':
      return t(
        'bots.groups.orchestration.reason.planningFailed',
        'Coordinator failed during planning.'
      )
    case 'botUnavailable':
      return t('bots.groups.orchestration.reason.botUnavailable', 'Bot is unavailable or stopped.')
    case 'reservationUnavailable':
      return t(
        'bots.groups.orchestration.reason.reservationUnavailable',
        'Turn reservation unavailable.'
      )
    case 'turnFailed':
      return t('bots.groups.orchestration.reason.turnFailed', 'Turn failed.')
    case 'stoppedByOwner':
      return t('bots.groups.orchestration.reason.stoppedByOwner', 'Stopped by owner.')
    case 'memberRemoved':
      return t('bots.groups.orchestration.reason.memberRemoved', 'Bot was removed from the group.')
    case 'fallbackMentioned':
      return t(
        'bots.groups.orchestration.reason.fallbackMentioned',
        'Fallback: dispatched bots mentioned by the coordinator.'
      )
    case 'fallbackSequential':
      return t(
        'bots.groups.orchestration.reason.fallbackSequential',
        'Fallback: sequential relay across remaining members.'
      )
  }
}

function TaskStatusIcon({
  status
}: {
  status: BotGroupOrchestrationTaskStatus
}): React.JSX.Element {
  switch (status) {
    case 'running':
      return <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
    case 'completed':
      return <CheckCircle2 className="size-3 shrink-0 text-muted-foreground" />
    case 'failed':
      return <AlertCircle className="size-3 shrink-0 text-chat-warning" />
    case 'stopped':
    case 'skipped':
      return <Square className="size-2.5 shrink-0 text-muted-foreground" />
    case 'pending':
      return <Circle className="size-2.5 shrink-0 text-muted-foreground" />
  }
}

export const BotGroupOrchestrationCard = memo(function BotGroupOrchestrationCard({
  run,
  onStop
}: {
  run: BotGroupOrchestrationRun
  onStop: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const active = isOrchestrationRunActive(run)
  const [expanded, setExpanded] = useState(true)

  const stageTotal = run.stages.length
  const statusLabel =
    run.status === 'planning'
      ? t('bots.groups.orchestration.statusPlanning', 'Planning…')
      : run.status === 'running'
        ? t('bots.groups.orchestration.statusStage', 'Stage {{current}}/{{total}}', {
            current: Math.min(Math.max(run.activeStageIndex + 1, 1), Math.max(stageTotal, 1)),
            total: Math.max(stageTotal, 1)
          })
        : run.status === 'completed'
          ? t('bots.groups.orchestration.statusCompleted', 'Completed')
          : run.status === 'stopped'
            ? t('bots.groups.orchestration.statusStopped', 'Stopped')
            : t('bots.groups.orchestration.statusFailed', 'Failed')

  const heading =
    run.mode === 'coordinator'
      ? run.coordinatorBotName
        ? t('bots.groups.orchestration.cardCoordinator', 'Orchestrated by {{name}}', {
            name: run.coordinatorBotName
          })
        : t('bots.groups.orchestration.cardCoordinatorGeneric', 'Coordinator orchestration')
      : t('bots.groups.orchestration.cardSequential', 'Sequential relay')

  return (
    <section
      data-group-orchestration={run.status}
      className="rounded-md border border-border bg-card/50 px-3 py-2 text-xs text-foreground"
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <Workflow className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium">{heading}</span>
        </button>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-3xs text-muted-foreground">
          {active ? <Loader2 className="size-2.5 animate-spin" /> : null}
          {statusLabel}
        </span>
        {active ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('bots.groups.orchestration.stopRun', 'Stop orchestration')}
            onClick={onStop}
          >
            <Square className="size-3" />
          </Button>
        ) : null}
      </div>

      {expanded ? (
        <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
          {run.summary || run.summaryCode ? (
            <p className="text-2xs text-muted-foreground [overflow-wrap:anywhere]">
              {run.summary ??
                (run.summaryCode ? orchestrationReasonText(run.summaryCode, t) : null)}
            </p>
          ) : null}

          {run.mode === 'coordinator' && run.coordinatorBotName ? (
            <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
              <TaskStatusIcon
                status={
                  run.status === 'planning'
                    ? 'running'
                    : run.stages.length === 0 && run.status === 'failed'
                      ? 'failed'
                      : run.stages.length === 0 && run.status === 'stopped'
                        ? 'stopped'
                        : 'completed'
                }
              />
              <span className="font-medium text-foreground">{run.coordinatorBotName}</span>
              <span>
                {run.status === 'planning'
                  ? t('bots.groups.orchestration.phasePlanning', 'Designing execution plan…')
                  : run.stages.length === 0 && run.status === 'failed'
                    ? t('bots.groups.orchestration.phasePlanFailed', 'Planning failed')
                    : run.stages.length === 0 && run.status === 'stopped'
                      ? t('bots.groups.orchestration.phasePlanStopped', 'Stopped during planning')
                      : t('bots.groups.orchestration.phasePlanned', 'Execution plan ready')}
              </span>
            </div>
          ) : null}

          {run.stages.length > 0 ? (
            <ol className="space-y-1.5">
              {run.stages.map((stage, index) => (
                <li
                  key={stage.id}
                  className="rounded-md border border-border/70 bg-background/60 px-2.5 py-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-2xs font-medium text-foreground">
                      {index + 1}.{' '}
                      {stage.title ||
                        (stage.kind === 'synthesize'
                          ? t('bots.groups.orchestration.badgeSynthesize', 'Synthesis')
                          : '')}
                    </span>
                    <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-3xs text-muted-foreground">
                      {stage.kind === 'synthesize'
                        ? t('bots.groups.orchestration.badgeSynthesize', 'Synthesis')
                        : stage.tasks.length > 1
                          ? t('bots.groups.orchestration.badgeParallel', 'Parallel · {{count}}', {
                              count: stage.tasks.length
                            })
                          : t('bots.groups.orchestration.badgeSerial', 'Serial')}
                    </span>
                  </div>
                  <ul className="mt-1 space-y-1">
                    {stage.tasks.map((task) => (
                      <li
                        key={`${stage.id}:${task.botId}`}
                        className="flex items-start gap-1.5 text-2xs"
                      >
                        <span className="mt-0.5">
                          <TaskStatusIcon status={task.status} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="font-medium text-foreground">{task.botName}</span>
                          {task.instruction ? (
                            <span className="ml-1.5 text-muted-foreground">{task.instruction}</span>
                          ) : null}
                          {task.error || task.errorCode ? (
                            <p className="text-chat-warning [overflow-wrap:anywhere]">
                              {task.error ??
                                (task.errorCode
                                  ? orchestrationReasonText(task.errorCode, t)
                                  : null)}
                            </p>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </section>
  )
})
