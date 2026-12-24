import { useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import type { WorkflowRunView } from '../../../../../../../shared/agent-status/presentation/workflow-run-view'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import { failedCountText, WORKFLOW_GLYPH, workflowPhaseTitle } from './worker-dock-workflow-words'

export type WorkerDockRowDetails = {
  title: string
  state: string
  /** Repeated here because Stop covers it in the row. */
  time?: React.ReactNode
  /** What it does now, or said last. */
  doing?: string
  note?: string
  failure?: string
  /** What it runs on and has used. */
  facts?: string
  run?: WorkflowRunView
}

const MAX_ERRORS = 3

function workflowErrors(run: WorkflowRunView) {
  return run.phases
    .flatMap((phase) => [...phase.agents, ...phase.rest])
    .filter((agent) => agent.error)
    .slice(0, MAX_ERRORS)
}

function WorkerDockRowDetailsCard({ details }: { details: WorkerDockRowDetails }) {
  const t = useTranslate()
  const { title, state, time, doing, note, failure, facts, run } = details
  const errors = run ? workflowErrors(run) : []
  return (
    <div className="flex flex-col gap-1.5">
      <div>
        <p className="line-clamp-3 font-medium text-foreground">{title}</p>
        <p className="text-muted-foreground tabular-nums">
          {state}
          {time ? <> · {time}</> : null}
        </p>
        {facts ? <p className="text-muted-foreground tabular-nums">{facts}</p> : null}
      </div>
      {failure ? <p className="line-clamp-6 text-destructive">{failure}</p> : null}
      {note ? <p className="line-clamp-4">{note}</p> : null}
      {doing ? <p className="line-clamp-4">{doing}</p> : null}
      {run ? (
        <ul className="flex flex-col gap-0.5">
          {run.phases.map((phase) => (
            <li key={phase.index ?? 'unphased'} className="flex items-center gap-1.5">
              <WorkerDockGlyph glyph={WORKFLOW_GLYPH[phase.state]} />
              <span className="min-w-0 flex-1 truncate">{workflowPhaseTitle(t, phase)}</span>
              {phase.failed ? (
                <span className="text-destructive">{failedCountText(t, phase.failed)}</span>
              ) : null}
              {phase.total ? (
                <span className="text-muted-foreground tabular-nums">
                  {phase.done}/{phase.total}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {errors.map((agent) => (
        <p key={agent.index} className="line-clamp-3 text-destructive">
          {agent.label}: {agent.error}
        </p>
      ))}
    </div>
  )
}

type CardSide = 'left' | 'right' | 'top'

// The card's width, its gap from the row and the window's edge.
const SIDE_ROOM = 256 + 12 + 8

/** Beside the list where it fits, else over the rows above. */
function cardSide(row: HTMLElement): CardSide {
  const { left, right } = row.getBoundingClientRect()
  return window.innerWidth - right >= SIDE_ROOM ? 'right' : left >= SIDE_ROOM ? 'left' : 'top'
}

/** The rest of a one-line row, beside the list on hover or keyboard focus. Read-only: opening the
 *  row shows it all, and the row's own label and description already say it. */
export function WorkerDockRowHoverCard({
  details,
  children
}: {
  /** Null when the row already shows everything. */
  details: WorkerDockRowDetails | null
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [side, setSide] = useState<CardSide>('right')
  const trigger = useRef<HTMLAnchorElement>(null)
  return (
    <HoverCard
      open={open && details !== null}
      onOpenChange={(next) => {
        if (next && trigger.current) {
          setSide(cardSide(trigger.current))
        }
        setOpen(next)
      }}
      openDelay={400}
      closeDelay={0}
    >
      <HoverCardTrigger asChild ref={trigger}>
        {children}
      </HoverCardTrigger>
      {details ? (
        <HoverCardContent
          aria-hidden="true"
          side={side}
          align={side === 'top' ? 'end' : 'start'}
          sideOffset={side === 'top' ? 4 : 12}
          collisionPadding={8}
          variant="row-details"
          // The list closes when the pointer leaves it, so the card is never somewhere to go.
          className="pointer-events-none"
        >
          <WorkerDockRowDetailsCard details={details} />
        </HoverCardContent>
      ) : null}
    </HoverCard>
  )
}
