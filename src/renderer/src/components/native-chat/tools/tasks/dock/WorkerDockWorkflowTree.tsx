import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { WorkerDockGrow } from './WorkerDockGrow'
import { useWorkerDockListMotion } from './use-worker-dock-list-motion'
import { useHeldWorkflowPhases } from './use-held-workflow-phases'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import { WorkerDockWorkflowAgentRow } from './WorkerDockWorkflowAgentRow'
import {
  failedCountText,
  WORKFLOW_GLYPH,
  workflowPhaseTitle,
  workflowStateWord
} from './worker-dock-workflow-words'
import type {
  WorkflowRunAgent,
  WorkflowRunPhase,
  WorkflowRunState,
  WorkflowRunView
} from '../../../../../../../shared/agent-status/presentation/workflow-run-view'

/** The run row's words, beside its progress: where a running run stands, what failed, and how an
 *  ended run ended. `rowState` is what the row itself says when it is not plainly running. */
export function workerDockWorkflowSummary(
  t: Translate,
  run: WorkflowRunView,
  rowState = ''
): { visible: string; status: string; failed: string; spoken: string } {
  const ending: Partial<Record<WorkflowRunState, string>> = {
    failed: t('components.native-chat.workflowRun.runFailed', 'Run failed'),
    stopped: workflowStateWord(t, 'stopped'),
    // The row's own "Status unavailable" already says it.
    unknown: rowState ? '' : workflowStateWord(t, 'unknown')
  }
  const current = run.current
  const position =
    current && current.count > 1
      ? t('components.native-chat.workflowRun.phasePosition', 'Phase {{position}}/{{phases}}', {
          position: current.position,
          phases: current.count
        })
      : ''
  const visible = [rowState, position, current?.title, ending[run.state]]
    .filter(Boolean)
    .join(' · ')
  // What the open tree does not say: how the run itself stands when it is not plainly running.
  const status = [rowState, ending[run.state]].filter(Boolean).join(' · ')
  const failed = run.failed > 0 ? failedCountText(t, run.failed) : ''
  const spoken = [
    rowState,
    position,
    current?.title,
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
  return { visible, status, failed, spoken }
}

// Through the middle of the phase marks' column.
const RAIL = 'pointer-events-none absolute left-3.5 w-px -translate-x-1/2 bg-border'

function Phase({
  phase,
  first,
  last,
  open,
  onToggle,
  showAll,
  onToggleAll,
  onEngage,
  visible,
  onOpenAgent
}: {
  phase: WorkflowRunPhase
  first: boolean
  last: boolean
  open: boolean
  onToggle: () => void
  showAll: boolean
  onToggleAll: () => void
  /** The user is working inside this phase's agents. */
  onEngage: () => void
  visible: boolean
  onOpenAgent?: (agentId: string, opener: HTMLElement) => void
}) {
  const t = useTranslate()
  const agentList = useWorkerDockListMotion<HTMLUListElement>()
  const restList = useWorkerDockListMotion<HTMLUListElement>()
  const word = workflowStateWord(t, phase.state)
  const title = workflowPhaseTitle(t, phase)
  const agentRow = (agent: WorkflowRunAgent) => (
    <WorkerDockWorkflowAgentRow
      key={agent.index}
      agent={agent}
      phaseTitle={phase.index === null ? '' : title}
      visible={visible}
      onOpen={onOpenAgent}
    />
  )
  // Agents counted by the host that the snapshot does not carry.
  const unlisted = phase.hidden - phase.rest.length
  const waiting = phase.state !== 'running' && phase.state !== 'done' && phase.state !== 'failed'
  const heading = (
    // Ends its counts on the agent rows' right edge.
    <span className="-mr-0.5 ml-0.5 flex min-w-0 flex-1 items-center gap-2">
      <WorkerDockGlyph glyph={WORKFLOW_GLYPH[phase.state]} />
      <span
        className={cn(
          'min-w-0 truncate text-xs',
          phase.state === 'running' || phase.state === 'failed'
            ? 'font-medium text-foreground'
            : 'font-normal text-muted-foreground'
        )}
      >
        {title}
      </span>
      {phase.total > 0 ? (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3 shrink-0 opacity-60 transition-transform duration-200 motion-reduce:transition-none',
            open && 'rotate-90'
          )}
        />
      ) : null}
      <span className="ml-auto flex shrink-0 items-baseline gap-1.5 text-2xs font-normal tabular-nums">
        {/* Open, its failed agents say so themselves. */}
        {phase.failed > 0 && !open ? (
          <span className="text-destructive">{failedCountText(t, phase.failed)}</span>
        ) : null}
        <span className={waiting ? undefined : 'sr-only'}>{word}</span>
        {phase.total > 0 ? (
          <span>
            {phase.done}/{phase.total}
          </span>
        ) : null}
      </span>
    </span>
  )
  return (
    <div data-worker-dock-workflow-phase={phase.state} className="relative">
      {/* The run's rail: it passes each phase's mark, and stops at the first and last. */}
      {first ? null : <span aria-hidden="true" className={cn(RAIL, 'top-0 h-1')} />}
      {last ? null : <span aria-hidden="true" className={cn(RAIL, 'bottom-0 top-5')} />}
      {phase.total > 0 ? (
        <Button
          type="button"
          variant="ghost-muted-inset"
          size="xs-compact"
          aria-expanded={open}
          onClick={onToggle}
          className="h-6 w-full justify-start"
        >
          {heading}
        </Button>
      ) : (
        <div className="flex h-6 w-full items-center px-1.5 text-muted-foreground">{heading}</div>
      )}
      <Collapsible open={open && phase.total > 0}>
        <CollapsibleContent animation="height" className="relative" inert={!open}>
          <ul
            ref={agentList}
            data-worker-dock-grow-list=""
            className="pb-1.5 pl-6"
            onFocus={onEngage}
          >
            {phase.agents.map(agentRow)}
            {phase.rest.length > 0 ? (
              <li>
                <Button
                  type="button"
                  variant="ghost-muted-inset"
                  size="xs-compact"
                  aria-expanded={showAll}
                  onClick={onToggleAll}
                  // Its words start where the agents' names do.
                  className="w-full justify-start"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={cn(
                      'mr-1 size-3 transition-transform duration-200 motion-reduce:transition-none',
                      showAll && 'rotate-90'
                    )}
                  />
                  {t('components.native-chat.workflowRun.more', '+{{count}} more', {
                    count: phase.rest.length
                  })}
                </Button>
                <Collapsible open={showAll}>
                  <CollapsibleContent animation="height" className="relative" inert={!showAll}>
                    <ul ref={restList} data-worker-dock-grow-list="">
                      {phase.rest.map(agentRow)}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              </li>
            ) : null}
            {unlisted > 0 ? (
              <li className="px-1 py-0.5 pl-7 text-2xs text-muted-foreground">
                {t('components.native-chat.workflowRun.notListed', '{{count}} more not listed', {
                  count: unlisted
                })}
              </li>
            ) : null}
          </ul>
        </CollapsibleContent>
      </Collapsible>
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
  onToggleAll,
  visible,
  onOpenAgent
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
  visible: boolean
  onOpenAgent?: (agentId: string, opener: HTMLElement) => void
}) {
  const phaseList = useWorkerDockListMotion<HTMLDivElement>()
  const { phases, hold, release } = useHeldWorkflowPhases(run.phases)
  // Recorded as the user's choice, so finishing does not close a phase they are using.
  const keepOpen = (index: number | null): void => {
    if (openPhases(index) === undefined) {
      onTogglePhase(index, true)
    }
  }
  return (
    <div
      id={id}
      ref={phaseList}
      data-worker-dock-grow-list=""
      data-worker-dock-workflow=""
      className="min-w-0 pb-2 pl-6 pr-1 pt-0.5"
      onPointerEnter={() => hold('pointer')}
      onPointerLeave={() => {
        // What only the pointer kept open stays open, so no row jumps on the way out.
        for (const phase of phases) {
          if (
            phase.autoOpen &&
            !run.phases.some((now) => now.index === phase.index && now.autoOpen)
          ) {
            keepOpen(phase.index)
          }
        }
        release('pointer')
      }}
      onFocus={(event) => {
        // Focus a press left behind moves nothing; only a keyboard user's place is held.
        if (event.target.matches(':focus-visible')) {
          hold('focus')
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          release('focus')
        }
      }}
    >
      {error ? (
        <p className="select-text break-words px-2 pb-1 text-xs text-foreground">{error}</p>
      ) : null}
      {phases.map((phase, at) => {
        const open = openPhases(phase.index) ?? phase.autoOpen
        return (
          <WorkerDockGrow key={phase.index ?? 'unphased'}>
            <Phase
              phase={phase}
              first={at === 0}
              last={at === phases.length - 1}
              open={open}
              onToggle={() => onTogglePhase(phase.index, !open)}
              showAll={showsAll(phase.index)}
              onToggleAll={() => {
                keepOpen(phase.index)
                onToggleAll(phase.index, !showsAll(phase.index))
              }}
              onEngage={() => keepOpen(phase.index)}
              visible={visible}
              onOpenAgent={onOpenAgent}
            />
          </WorkerDockGrow>
        )
      })}
    </div>
  )
}
