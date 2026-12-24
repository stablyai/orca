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
): { visible: string; failed: string; spoken: string } {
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
  return { visible, failed, spoken }
}

function Phase({
  phase,
  open,
  onToggle,
  showAll,
  onToggleAll,
  onEngage,
  visible,
  onOpenAgent
}: {
  phase: WorkflowRunPhase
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
  const agentList = useWorkerDockListMotion<HTMLUListElement>({ moves: true })
  const restList = useWorkerDockListMotion<HTMLUListElement>({ moves: true })
  const word = workflowStateWord(t, phase.state)
  // The mark says running or done; the hollow ring stands for several states, so those are written.
  const wrote = phase.state !== 'running' && phase.state !== 'done' && phase.state !== 'failed'
  const agentRow = (agent: WorkflowRunAgent) => (
    <WorkerDockWorkflowAgentRow
      key={agent.index}
      agent={agent}
      visible={visible}
      onOpen={onOpenAgent}
    />
  )
  const title = workflowPhaseTitle(t, phase)
  // Agents counted by the host that the snapshot does not carry.
  const unlisted = phase.hidden - phase.rest.length
  const heading = (
    // Ends its counts on the agent rows' right edge.
    <span className="-mr-0.5 flex min-w-0 flex-1 items-center gap-1">
      <WorkerDockGlyph glyph={WORKFLOW_GLYPH[phase.state]} />
      <span className="min-w-0 truncate text-foreground">{title}</span>
      <span className={wrote ? 'ml-auto shrink-0' : 'sr-only'}>{word}</span>
      {/* Open, its failed agents say so themselves. */}
      {phase.failed > 0 && !open ? (
        <span className="ml-auto shrink-0 text-destructive">
          {failedCountText(t, phase.failed)}
        </span>
      ) : null}
      {phase.total > 0 ? (
        <span
          className={cn('shrink-0 tabular-nums', !wrote && (open || !phase.failed) && 'ml-auto')}
        >
          {phase.done}/{phase.total}
        </span>
      ) : null}
    </span>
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
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 transition-transform duration-200 motion-reduce:transition-none',
              open && 'rotate-90'
            )}
          />
          {heading}
        </Button>
      ) : (
        // Nothing to open: the spacer keeps it in line with the phases that have a chevron.
        <div className="flex h-5 items-center gap-1 px-1.5 text-xs font-medium text-muted-foreground">
          <span aria-hidden="true" className="size-3 shrink-0" />
          {heading}
        </div>
      )}
      <Collapsible open={open && phase.total > 0}>
        <CollapsibleContent animation="height" inert={!open}>
          <ul
            ref={agentList}
            data-worker-dock-grow-list=""
            className="pb-1 pl-8"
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
                  className="w-full justify-start"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={cn(
                      'size-3 transition-transform duration-200 motion-reduce:transition-none',
                      showAll && 'rotate-90'
                    )}
                  />
                  {t('components.native-chat.workflowRun.more', '+{{count}} more', {
                    count: phase.rest.length
                  })}
                </Button>
                <Collapsible open={showAll}>
                  <CollapsibleContent animation="height" inert={!showAll}>
                    <ul ref={restList} data-worker-dock-grow-list="">
                      {phase.rest.map(agentRow)}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              </li>
            ) : null}
            {unlisted > 0 ? (
              <li className="px-1 py-0.5 pl-5.5 text-2xs text-muted-foreground">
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
  onEngage,
  visible,
  onPointer,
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
  /** The user is working inside the tree, so the run finishing must not close it. */
  onEngage: () => void
  visible: boolean
  /** The pointer came onto the tree, or left it. */
  onPointer: (inside: boolean) => void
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
      className="min-w-0 pb-2 pl-6 pr-1"
      onPointerEnter={() => {
        hold('pointer')
        onPointer(true)
      }}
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
        onPointer(false)
      }}
      onFocus={(event) => {
        // Focus a press left behind moves nothing; only a keyboard user's place is held.
        if (event.target.matches(':focus-visible')) {
          hold('focus')
        }
        onEngage()
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          release('focus')
        }
      }}
    >
      {error ? (
        <p className="select-text break-words px-2 pb-1 text-xs text-destructive">{error}</p>
      ) : null}
      {phases.map((phase) => {
        const open = openPhases(phase.index) ?? phase.autoOpen
        return (
          <WorkerDockGrow key={phase.index ?? 'unphased'}>
            <Phase
              phase={phase}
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
