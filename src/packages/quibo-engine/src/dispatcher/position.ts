import { z } from 'zod'
import type {
  Actor,
  ClaimRef,
  EngineContext,
  Id,
  Queryable,
  Ticket,
  TicketEvent,
  WorkflowStep
} from '../contracts'

export const MAX_RETURNS = 3

/** Why the next agent runs again. A null text means only that the step was rejected. */
export type StepNote = { from: 'person' | 'report'; step: string; text: string | null }

export type Position = {
  workflow: string
  /** Null once every step is finished. */
  step: string | null
  stepIndex: number
  personStep: boolean
  round: number
  returns: number
  note: StepNote | null
  reopens: number
  revision: number
}

/** A position to store and what the ticket's timeline says about it, written together. */
export type Move = {
  position: Position
  events: { type: string; data: { text: string } & Record<string, unknown> }[]
}

export const moveSchema = z.object({
  position: z.custom<Position>(),
  events: z.custom<Move['events']>()
})

type PositionRow = {
  workflow: string
  step: string | null
  step_index: number
  person_step: boolean
  round: number
  returns: number
  note: StepNote | null
  reopens: number
  revision: number
}

/** Only workflows with step kinds keep a position; every other ticket runs as it always has. */
export const keepsPosition = (steps: WorkflowStep[]): boolean => steps.some(({ kind }) => kind)

export async function readPosition(db: Queryable, ticketId: Id): Promise<Position | null> {
  const [row] = await db.query<PositionRow>('SELECT * FROM ticket_positions WHERE ticket_id = $1', [
    ticketId
  ])
  return row
    ? {
        workflow: row.workflow,
        step: row.step,
        stepIndex: row.step_index,
        personStep: row.person_step,
        round: row.round,
        returns: row.returns,
        note: row.note,
        reopens: row.reopens,
        revision: row.revision
      }
    : null
}

/** Call only under the claim. A move that is already stored, or older, changes nothing. */
export async function writeMove(
  context: Pick<EngineContext, 'events'>,
  tx: Queryable,
  actor: Actor,
  { ticketId, claimNumber, machineId }: ClaimRef & { machineId: Id },
  { position, events }: Move
): Promise<void> {
  const written = await tx.query(
    `INSERT INTO ticket_positions AS p (ticket_id, workflow, step, step_index, person_step, round,
       returns, note, reopens, claim_number, revision, machine_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (ticket_id) DO UPDATE SET workflow = EXCLUDED.workflow, step = EXCLUDED.step,
       step_index = EXCLUDED.step_index, person_step = EXCLUDED.person_step,
       round = EXCLUDED.round, returns = EXCLUDED.returns, note = EXCLUDED.note,
       reopens = EXCLUDED.reopens, claim_number = EXCLUDED.claim_number,
       revision = EXCLUDED.revision, machine_id = EXCLUDED.machine_id
     WHERE (EXCLUDED.claim_number, EXCLUDED.revision) > (p.claim_number, p.revision)
     RETURNING 1 AS ok`,
    [
      ticketId,
      position.workflow,
      position.step,
      position.stepIndex,
      position.personStep,
      position.round,
      position.returns,
      position.note && JSON.stringify(position.note),
      position.reopens,
      claimNumber,
      position.revision,
      machineId
    ]
  )
  if (written.length === 0) {
    return
  }
  for (const event of events) {
    await context.events.append(tx, { ticketId, author: actor, ...event })
  }
}

/** The steps' own place when they are unchanged, else the only step with that name; -1 if gone. */
export function placeOf({ step, stepIndex }: Position, steps: WorkflowStep[]): number {
  if (steps[stepIndex]?.name === step) {
    return stepIndex
  }
  const named = steps.flatMap(({ name }, index) => (name === step ? [index] : []))
  return named.length === 1 ? named[0] : -1
}

const at = (steps: WorkflowStep[], index: number) => ({
  step: steps[index]?.name ?? null,
  stepIndex: index,
  personStep: steps[index]?.kind === 'person'
})

const reached = (steps: WorkflowStep[], index: number, verb = 'Reached') => ({
  type: 'step.reached',
  data: {
    text: steps[index]
      ? `${verb} step ${steps[index].name} (${index + 1} of ${steps.length})`
      : 'Every step is finished',
    step: steps[index]?.name ?? null
  }
})

/** The first position of a ticket that has none. */
export const firstMove = (
  { workflowName }: Ticket,
  steps: WorkflowStep[],
  index: number,
  reopens: number
): Move => ({
  position: {
    workflow: workflowName ?? '',
    ...at(steps, index),
    round: 1,
    returns: 0,
    note: null,
    reopens,
    revision: 1
  },
  events: [reached(steps, index)]
})

/** On to the step at `index`, or to the end. The note was for the step that is now finished. */
export const moveOn = (position: Position, steps: WorkflowStep[], index: number): Move => ({
  position: { ...position, ...at(steps, index), note: null, revision: position.revision + 1 },
  events: [reached(steps, index)]
})

/** Null when the ticket has used up its returns, or the step has none. */
export function moveBack(
  position: Position,
  steps: WorkflowStep[],
  index: number,
  note: StepNote
): Move | null {
  const { name, returnsTo } = steps[index]
  const target = steps.findIndex((step) => step.name === returnsTo)
  if (!returnsTo || target === -1 || target >= index || position.returns >= MAX_RETURNS) {
    return null
  }
  const returns = position.returns + 1
  const why = note.from === 'person' ? 'was rejected' : 'reported FAIL'
  return {
    position: {
      ...position,
      ...at(steps, target),
      round: position.round + 1,
      returns,
      note,
      revision: position.revision + 1
    },
    events: [
      {
        type: 'step.returned',
        data: {
          text: `Went back from ${name} to ${returnsTo}, because ${name} ${why} (return ${returns} of ${MAX_RETURNS})`,
          step: name,
          returnsTo,
          returns
        }
      }
    ]
  }
}

/** Times a person put the ticket back to work; only the owner's give it new returns. */
export const personResumes = (history: TicketEvent[]): TicketEvent[] =>
  history.filter(({ type, author, data: { changes } }) => {
    const status =
      typeof changes === 'object' && changes !== null && 'status' in changes && changes.status
    return (
      type === 'ticket.updated' &&
      author.kind === 'person' &&
      (status === 'open' || status === 'needs-approval')
    )
  })

/** Where a new run of the ticket picks up, or why it cannot. A null move means nothing changed. */
export function resumeMove(
  position: Position,
  { workflowName }: Ticket,
  steps: WorkflowStep[],
  resumes: TicketEvent[]
): { index: number; move: Move | null } | { lostGate: string } {
  const since = resumes.slice(position.reopens)
  const reopened = since.length > 0
  const byOwner = since.some(({ author }) => author.role === 'owner')
  const sameFlow = position.workflow === (workflowName ?? '')
  const found = position.step !== null && sameFlow ? placeOf(position, steps) : -1
  const lostGate = position.personStep && steps[found]?.kind !== 'person'
  if (lostGate && !reopened) {
    return {
      lostGate: `The ticket waits for the owner at ${position.step}, but its workflow no longer has that step`
    }
  }
  const startOver = found === -1 || lostGate
  if (!reopened && !startOver) {
    return { index: found, move: null }
  }
  const index = startOver ? 0 : found
  return {
    index,
    move: {
      position: {
        ...position,
        workflow: workflowName ?? '',
        ...at(steps, index),
        round: position.round + 1,
        returns: byOwner || position.step === null ? 0 : position.returns,
        note: startOver ? null : position.note,
        reopens: resumes.length,
        revision: position.revision + 1
      },
      events: [reached(steps, index, startOver ? 'Started again at' : 'Continued at')]
    }
  }
}
