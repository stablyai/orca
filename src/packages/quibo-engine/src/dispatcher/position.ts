import { z } from 'zod'
import type { Actor, ClaimRef, EngineContext, Id, Queryable, WorkflowStep } from '../contracts'

/** Why the next agent runs again. A null text means only that the step was rejected. */
export type StepNote = {
  from: 'person' | 'report' | 'github' | 'commits'
  step: string
  text: string | null
  /** The review bot's open threads, for the agent to answer. */
  threads?: string[]
}

/** The PASS that later commits are compared with. */
export type Tested = {
  step: string
  commit: string | null
  /** What the engine last pushed: it merges the base branch in after a test. */
  delivered: string | null
  at: string
}

export type Merged = { number: number; at: string }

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
  tested: Tested | null
  /** The merge that took the ticket past its merge step in this round. */
  merged: Merged | null
  /** Only a merge after this counts; null counts any. */
  mergesFrom: string | null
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
  tested: Tested | null
  merged: Merged | null
  merges_from: Date | null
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
        revision: row.revision,
        tested: row.tested,
        merged: row.merged,
        mergesFrom: row.merges_from?.toISOString() ?? null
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
       returns, note, reopens, claim_number, revision, machine_id, tested, merged, merges_from)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (ticket_id) DO UPDATE SET workflow = EXCLUDED.workflow, step = EXCLUDED.step,
       step_index = EXCLUDED.step_index, person_step = EXCLUDED.person_step,
       round = EXCLUDED.round, returns = EXCLUDED.returns, note = EXCLUDED.note,
       reopens = EXCLUDED.reopens, claim_number = EXCLUDED.claim_number,
       revision = EXCLUDED.revision, machine_id = EXCLUDED.machine_id,
       tested = EXCLUDED.tested, merged = EXCLUDED.merged, merges_from = EXCLUDED.merges_from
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
      machineId,
      position.tested && JSON.stringify(position.tested),
      position.merged && JSON.stringify(position.merged),
      position.mergesFrom
    ]
  )
  if (written.length === 0) {
    return
  }
  for (const event of events) {
    await context.events.append(tx, { ticketId, author: actor, ...event })
  }
}
