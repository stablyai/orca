import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import type { WorkerDockGlyph as Glyph } from './worker-dock-card-order'
import type {
  WorkflowRunAgentState,
  WorkflowRunPhase,
  WorkflowRunPhaseState,
  WorkflowRunState,
  WorkflowRunView
} from '../../../../../../../shared/agent-status/presentation/workflow-run-view'

const GLYPH: Record<WorkflowRunPhaseState | WorkflowRunAgentState, Glyph> = {
  failed: 'failed',
  running: 'running',
  queued: 'queued',
  stopped: 'queued',
  unknown: 'queued',
  'not-run': 'queued',
  done: 'done'
}

function stateWord(t: Translate, state: WorkflowRunPhaseState | WorkflowRunAgentState): string {
  switch (state) {
    case 'failed':
      return t('components.native-chat.workflowRun.failed', 'Failed')
    case 'running':
      return t('components.native-chat.workflowRun.running', 'Running')
    case 'queued':
      return t('components.native-chat.workflowRun.queued', 'Queued')
    case 'stopped':
      return t('components.native-chat.workflowRun.stopped', 'Stopped')
    case 'unknown':
      return t('components.native-chat.workflowRun.unknown', 'Status unknown')
    case 'not-run':
      return t('components.native-chat.workflowRun.notRun', 'Not run')
    case 'done':
      return t('components.native-chat.workflowRun.done', 'Done')
  }
}

function failedCountText(t: Translate, count: number): string {
  return t('components.native-chat.workflowRun.failedCount', '{{count}} failed', { count })
}

/** The run row's second line: done of dispatched, what failed, and how an ended run ended. */
export function workerDockWorkflowSummary(
  t: Translate,
  run: WorkflowRunView
): { visible: string; failed: string; spoken: string } {
  const ending: Partial<Record<WorkflowRunState, string>> = {
    failed: t('components.native-chat.workflowRun.runFailed', 'Run failed'),
    stopped: stateWord(t, 'stopped'),
    unknown: stateWord(t, 'unknown')
  }
  const visible = [`${run.done}/${run.total}`, ending[run.state]].filter(Boolean).join(' · ')
  const failed = run.failed > 0 ? failedCountText(t, run.failed) : ''
  const spoken = [
    t(
      'components.native-chat.workflowRun.progress',
      '{{done}} of {{total}} dispatched agents done',
      { done: run.done, total: run.total }
    ),
    ending[run.state],
    failed
  ]
    .filter(Boolean)
    .join(' · ')
  return { visible, failed, spoken }
}

function Phase({
  phase,
  open,
  onToggle
}: {
  phase: WorkflowRunPhase
  open: boolean
  onToggle: () => void
}) {
  const t = useTranslate()
  const title =
    phase.index === null ? t('components.native-chat.workflowRun.unphased', 'Agents') : phase.title
  return (
    <div data-worker-dock-workflow-phase={phase.state}>
      <Button
        type="button"
        variant="ghost-muted-inset"
        size="xs-compact"
        aria-expanded={open}
        onClick={onToggle}
        className="w-full justify-start"
      >
        <ChevronRight aria-hidden="true" className={cn('size-3', open && 'rotate-90')} />
        <WorkerDockGlyph glyph={GLYPH[phase.state]} />
        <span className="min-w-0 truncate text-foreground">{title}</span>
        <span className="sr-only">{stateWord(t, phase.state)}</span>
        <span className="ml-auto shrink-0 tabular-nums">
          {phase.done}/{phase.total}
        </span>
        {phase.failed > 0 ? (
          <span className="shrink-0 text-destructive">{failedCountText(t, phase.failed)}</span>
        ) : null}
      </Button>
      {open && phase.total > 0 ? (
        <ul className="pb-1 pl-6">
          {phase.agents.map((agent) => (
            <li
              key={agent.index}
              data-worker-dock-workflow-agent={agent.state}
              className="flex items-start gap-1.5 px-1 py-0.5 text-xs"
            >
              <span className="flex h-4 items-center">
                <WorkerDockGlyph glyph={GLYPH[agent.state]} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 truncate">{agent.label}</span>
                  <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
                    {stateWord(t, agent.state)}
                  </span>
                </span>
                {agent.error ? (
                  <span
                    className="block select-text truncate text-2xs text-destructive"
                    title={agent.error}
                  >
                    {agent.error}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
          {phase.hidden > 0 ? (
            <li className="px-1 py-0.5 pl-5.5 text-2xs text-muted-foreground">
              {t('components.native-chat.workflowRun.more', '+{{count}} more', {
                count: phase.hidden
              })}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  )
}

/** A workflow run's phases and their agents, under its dock row. */
export function WorkerDockWorkflowTree({
  id,
  run,
  error,
  openPhases,
  onTogglePhase
}: {
  id: string
  run: WorkflowRunView
  /** Why a failed run failed, as the provider said it. */
  error: string | null
  /** The user's own choice per phase; absent follows the phase's state. */
  openPhases: (index: number | null) => boolean | undefined
  onTogglePhase: (index: number | null, open: boolean) => void
}) {
  return (
    <div id={id} data-worker-dock-workflow="" className="min-w-0 pb-2 pl-6 pr-2">
      {error ? (
        <p className="line-clamp-3 select-text break-words px-2 pb-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {run.phases.map((phase) => {
        const open = openPhases(phase.index) ?? phase.autoOpen
        return (
          <Phase
            key={phase.index ?? 'unphased'}
            phase={phase}
            open={open}
            onToggle={() => onTogglePhase(phase.index, !open)}
          />
        )
      })}
    </div>
  )
}
