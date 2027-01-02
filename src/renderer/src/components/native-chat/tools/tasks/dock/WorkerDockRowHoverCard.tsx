import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import type {
  WorkflowRunAgent,
  WorkflowRunView
} from '#shared/agent-status/presentation/workflow-run-view'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import { failedCountText, WORKFLOW_GLYPH, workflowPhaseTitle } from './worker-dock-workflow-words'

export type WorkerDockRowDetails = {
  title: string
  state: string
  /** The state is a failure. */
  failed?: boolean
  /** Repeated here because Stop covers it in the row. */
  time?: React.ReactNode
  /** What it does now, or said last. */
  doing?: string
  note?: string
  failure?: string
  /** What it runs on and has used. */
  facts?: string
  hasSubagentModel?: boolean
  run?: WorkflowRunView
}

const MAX_ERRORS = 3

/** The failed agents the card names: the first few of the run, by phase. */
function workflowErrors(run: WorkflowRunView): Map<number | null, WorkflowRunAgent[]> {
  const named = new Map<number | null, WorkflowRunAgent[]>()
  let room = MAX_ERRORS
  for (const phase of run.phases) {
    const agents = [...phase.agents, ...phase.rest].filter((agent) => agent.error).slice(0, room)
    room -= agents.length
    named.set(phase.index, agents)
  }
  return named
}

function AgentError({ agent }: { agent: WorkflowRunAgent }) {
  return (
    <div>
      <p className="truncate text-muted-foreground">{agent.label}</p>
      <p className="line-clamp-3">{agent.error}</p>
    </div>
  )
}

function WorkerDockRowDetailsCard({ details }: { details: WorkerDockRowDetails }) {
  const t = useTranslate()
  const { title, state, failed, time, doing, note, failure, facts, run } = details
  const errors = run ? workflowErrors(run) : null
  const named = errors ? [...errors.values()].flat() : []
  // A failed run's own errors are the news; its counts are in the row beside the card.
  const phases = failed && named.length > 0 ? [] : (run?.phases ?? [])
  const reason = named.some((agent) => agent.error === failure) ? '' : failure
  return (
    <div className="flex flex-col gap-2">
      <div>
        <p className="line-clamp-3 font-medium text-foreground">{title}</p>
        <p className="text-muted-foreground tabular-nums">
          {/* The card's one red: what went wrong reads as plain text under it. */}
          <span className={cn(failed && 'text-destructive')}>{state}</span>
          {/* `time` can render nothing (a row with no known time), so the dot shows only beside text. */}
          <span className="not-empty:before:content-['_·_']">{time}</span>
        </p>
        {facts ? <p className="text-muted-foreground tabular-nums">{facts}</p> : null}
      </div>
      {reason ? <p className="line-clamp-6">{reason}</p> : null}
      {phases.length === 0
        ? named.map((agent) => <AgentError key={agent.index} agent={agent} />)
        : null}
      {note ? <p className="line-clamp-4">{note}</p> : null}
      {doing ? <p className="line-clamp-4">{doing}</p> : null}
      {phases.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {phases.map((phase) => {
            const agents = errors?.get(phase.index) ?? []
            return (
              <li key={phase.index ?? 'unphased'} className="flex gap-1.5">
                <span className="flex h-4 shrink-0 items-center">
                  <WorkerDockGlyph glyph={WORKFLOW_GLYPH[phase.state]} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex gap-1.5">
                    <span className="min-w-0 flex-1 truncate">{workflowPhaseTitle(t, phase)}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {phase.failed > agents.length
                        ? `${failedCountText(t, phase.failed)} · `
                        : null}
                      {phase.total ? `${phase.done}/${phase.total}` : null}
                    </span>
                  </p>
                  {agents.map((agent) => (
                    <div key={agent.index} className="pt-1">
                      <AgentError agent={agent} />
                    </div>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}

type CardSide = 'left' | 'right' | 'top'

function scrollPreview(event: WheelEvent, card: HTMLElement): void {
  if (event.ctrlKey || event.shiftKey || event.deltaY === 0) {
    return
  }
  const before = card.scrollTop
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? card.clientHeight : 1
  card.scrollTop += event.deltaY * unit
  if (card.scrollTop !== before) {
    event.preventDefault()
  }
}

const SIDE_GAP = 12
// The card's width, its gap from the list's row and the window's edge.
const SIDE_ROOM = 256 + SIDE_GAP + 8

const CHAT_LOOK = ['--chat-font-family', '--chat-font-size', '--chat-ui-font-size'] as const

type CardPlace = { side: CardSide; offset: number; look: React.CSSProperties }

/** Beside the list where it fits, else over the rows above; in the row's own chat font and size,
 *  which the card, drawn outside the chat, does not inherit. */
function cardPlace(row: HTMLElement): CardPlace {
  const own = row.getBoundingClientRect()
  // A workflow's agent rows are indented, so the card clears the edge of the row that holds them.
  const { left, right } = (row.closest('[data-worker-dock-row]') ?? row).getBoundingClientRect()
  const chat = getComputedStyle(row)
  const look = Object.fromEntries(
    CHAT_LOOK.flatMap((name) => {
      const value = chat.getPropertyValue(name)
      return value ? [[name, value]] : []
    })
  )
  if (window.innerWidth - right >= SIDE_ROOM) {
    return { side: 'right', offset: right - own.right + SIDE_GAP, look }
  }
  return left >= SIDE_ROOM
    ? { side: 'left', offset: own.left - left + SIDE_GAP, look }
    : { side: 'top', offset: 4, look }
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
  const [{ side, offset, look }, setPlace] = useState<CardPlace>({
    side: 'right',
    offset: SIDE_GAP,
    look: {}
  })
  const trigger = useRef<HTMLAnchorElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  // Keep the pointer over the row so scrolling the model doesn't dismiss the dock.
  useEffect(() => {
    const row = trigger.current
    if (!open || !details?.hasSubagentModel || !row) {
      return
    }
    const wheel = (event: WheelEvent): void => {
      if (preview.current) {
        scrollPreview(event, preview.current)
      }
    }
    row.addEventListener('wheel', wheel, { passive: false })
    return () => row.removeEventListener('wheel', wheel)
  }, [open, details?.hasSubagentModel])
  // Over the list, the card would block the rows under it; beside it, the pointer can go in to scroll.
  const reachable = side !== 'top'
  return (
    <HoverCard
      open={open && details !== null}
      onOpenChange={(next) => {
        if (next && trigger.current) {
          setPlace(cardPlace(trigger.current))
        }
        setOpen(next)
      }}
      openDelay={400}
      closeDelay={reachable ? 120 : 0}
    >
      <HoverCardTrigger
        asChild
        ref={trigger}
        onKeyDown={(event) => {
          const card = preview.current
          if (
            !open ||
            !details?.hasSubagentModel ||
            !card ||
            card.scrollHeight <= card.clientHeight
          ) {
            return
          }
          if (event.key === 'PageDown' || event.key === 'PageUp') {
            event.preventDefault()
            card.scrollTop += card.clientHeight * (event.key === 'PageDown' ? 1 : -1)
          }
        }}
      >
        {children}
      </HoverCardTrigger>
      {details ? (
        <HoverCardContent
          ref={preview}
          aria-hidden="true"
          side={side}
          align={side === 'top' ? 'end' : 'start'}
          sideOffset={offset}
          collisionPadding={8}
          variant="chat-row-details"
          className={cn(!reachable && 'pointer-events-none')}
        >
          <div className="native-chat-appearance text-xs leading-4" style={look}>
            <WorkerDockRowDetailsCard details={details} />
          </div>
        </HoverCardContent>
      ) : null}
    </HoverCard>
  )
}
