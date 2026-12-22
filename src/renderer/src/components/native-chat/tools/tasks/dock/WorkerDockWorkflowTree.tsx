import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import type { WorkerDockGlyph as Glyph } from './worker-dock-card-order'
import type {
  WorkflowRunAgent,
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

function phasePlaceholder(t: Translate, index: number): string {
  return t('components.native-chat.workflowRun.phaseTitle', 'Phase {{index}}', { index })
}

/** The run row's second line: where a running run stands or done of dispatched, what failed, and
 *  how an ended run ended. `rowState` is what the row itself says when it is not plainly running. */
export function workerDockWorkflowSummary(
  t: Translate,
  run: WorkflowRunView,
  rowState = ''
): { visible: string; failed: string; spoken: string } {
  const ending: Partial<Record<WorkflowRunState, string>> = {
    failed: t('components.native-chat.workflowRun.runFailed', 'Run failed'),
    stopped: stateWord(t, 'stopped'),
    // The row's own "Status unavailable" already says it.
    unknown: rowState ? '' : stateWord(t, 'unknown')
  }
  const current = run.current
  const position = current
    ? t('components.native-chat.workflowRun.phasePosition', 'Phase {{position}}/{{phases}}', {
        position: current.position,
        phases: current.count
      })
    : ''
  const { done, total } = current ?? run
  const visible = [rowState, position, current?.title, `${done}/${total}`, ending[run.state]]
    .filter(Boolean)
    .join(' · ')
  const failed = run.failed > 0 ? failedCountText(t, run.failed) : ''
  const spoken = [
    rowState,
    position,
    current?.title,
    t(
      'components.native-chat.workflowRun.progress',
      '{{done}} of {{total}} dispatched agents done',
      { done, total }
    ),
    ending[run.state],
    failed
  ]
    .filter(Boolean)
    .join(' · ')
  return { visible, failed, spoken }
}

function Agent({ agent }: { agent: WorkflowRunAgent }) {
  const t = useTranslate()
  return (
    <li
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
          <span className="block select-text break-words text-2xs text-destructive">
            {agent.error}
          </span>
        ) : null}
      </span>
    </li>
  )
}

function Phase({
  phase,
  open,
  onToggle,
  showAll,
  onToggleAll,
  onEngage
}: {
  phase: WorkflowRunPhase
  open: boolean
  onToggle: () => void
  showAll: boolean
  onToggleAll: () => void
  /** The user is working inside this phase's agents. */
  onEngage: () => void
}) {
  const t = useTranslate()
  const title =
    phase.index === null
      ? t('components.native-chat.workflowRun.unphased', 'Agents')
      : phase.title || phasePlaceholder(t, phase.index)
  // Agents counted by the host that the snapshot does not carry.
  const unlisted = phase.hidden - phase.rest.length
  const heading = (
    <>
      <WorkerDockGlyph glyph={GLYPH[phase.state]} />
      <span className="min-w-0 truncate text-foreground">{title}</span>
      <span className="sr-only">{stateWord(t, phase.state)}</span>
      <span className="ml-auto shrink-0 tabular-nums">
        {phase.done}/{phase.total}
      </span>
      {phase.failed > 0 ? (
        <span className="shrink-0 text-destructive">{failedCountText(t, phase.failed)}</span>
      ) : null}
    </>
  )
  return (
    <div data-worker-dock-workflow-phase={phase.state}>
      {phase.total > 0 ? (
        <Button
          type="button"
          variant="ghost-muted-inset"
          size="xs-compact"
          aria-expanded={open}
          onClick={onToggle}
          className="w-full justify-start"
        >
          <ChevronRight aria-hidden="true" className={cn('size-3', open && 'rotate-90')} />
          {heading}
        </Button>
      ) : (
        // Nothing to open: the spacer keeps it in line with the phases that have a chevron.
        <div className="flex h-5 items-center gap-1 px-1.5 text-xs font-medium text-muted-foreground">
          <span aria-hidden="true" className="size-3 shrink-0" />
          {heading}
        </div>
      )}
      {open && phase.total > 0 ? (
        <ul className="pb-1 pl-6" onFocus={onEngage}>
          {phase.agents.map((agent) => (
            <Agent key={agent.index} agent={agent} />
          ))}
          {phase.rest.length > 0 ? (
            <li>
              <Button
                type="button"
                variant="ghost-muted-inset"
                size="xs-compact"
                aria-expanded={showAll}
                onClick={onToggleAll}
                className="w-full justify-start"
              >
                <ChevronRight aria-hidden="true" className={cn('size-3', showAll && 'rotate-90')} />
                {t('components.native-chat.workflowRun.more', '+{{count}} more', {
                  count: phase.rest.length
                })}
              </Button>
            </li>
          ) : null}
          {showAll ? phase.rest.map((agent) => <Agent key={agent.index} agent={agent} />) : null}
          {unlisted > 0 ? (
            <li className="px-1 py-0.5 pl-5.5 text-2xs text-muted-foreground">
              {t('components.native-chat.workflowRun.notListed', '{{count}} more not listed', {
                count: unlisted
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
  onTogglePhase,
  showsAll,
  onToggleAll
}: {
  id: string
  run: WorkflowRunView
  /** Why a failed run failed, as the provider said it. */
  error: string | null
  /** The user's own choice per phase; absent follows the phase's state. */
  openPhases: (index: number | null) => boolean | undefined
  onTogglePhase: (index: number | null, open: boolean) => void
  /** Whether the user asked for every agent of a phase. */
  showsAll: (index: number | null) => boolean
  onToggleAll: (index: number | null, all: boolean) => void
}) {
  // Recorded as the user's choice, so finishing does not close a phase they are using.
  const keepOpen = (index: number | null): void => {
    if (openPhases(index) === undefined) {
      onTogglePhase(index, true)
    }
  }
  return (
    <div id={id} data-worker-dock-workflow="" className="min-w-0 pb-2 pl-6 pr-2">
      {error ? (
        <p className="select-text break-words px-2 pb-1 text-xs text-destructive">{error}</p>
      ) : null}
      {run.phases.map((phase) => {
        const open = openPhases(phase.index) ?? phase.autoOpen
        return (
          <Phase
            key={phase.index ?? 'unphased'}
            phase={phase}
            open={open}
            onToggle={() => onTogglePhase(phase.index, !open)}
            showAll={showsAll(phase.index)}
            onToggleAll={() => {
              keepOpen(phase.index)
              onToggleAll(phase.index, !showsAll(phase.index))
            }}
            onEngage={() => keepOpen(phase.index)}
          />
        )
      })}
    </div>
  )
}
