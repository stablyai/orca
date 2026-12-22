import { z } from 'zod'
import type {
  EvaluatedRequirement,
  EvaluationRun,
  Id,
  Queryable,
  TicketEvaluation
} from '../contracts'
import { scoreOf } from './answer'

export type EvaluationRow = {
  requirements: EvaluatedRequirement[]
  summary: string
  pr_number: number
  commit_sha: string
  model: string | null
  cost_usd: number | null
  partial: boolean
  evaluated_at: string
}

/** A ticket's newest result as `evaluation`, and its last event as `evaluation_event`. */
export const EVALUATION_COLUMNS = `
  (SELECT to_jsonb(v) FROM ticket_evaluations v WHERE v.ticket_id = tickets.id
   ORDER BY v.evaluated_at DESC LIMIT 1) AS evaluation,
  (SELECT jsonb_build_object('type', type, 'data', data) FROM events
   WHERE ticket_id = tickets.id AND type LIKE 'evaluation.%'
   ORDER BY sequence DESC LIMIT 1) AS evaluation_event`

export const toEvaluation = (row: EvaluationRow | null): TicketEvaluation | null =>
  row && {
    requirements: row.requirements,
    summary: row.summary,
    score: scoreOf(row.requirements),
    prNumber: row.pr_number,
    commitSha: row.commit_sha,
    model: row.model,
    costUsd: row.cost_usd,
    partial: row.partial,
    evaluatedAt: new Date(row.evaluated_at).toISOString()
  }

const runEvent = z.object({
  type: z.string(),
  data: z.object({
    at: z.string(),
    deadline: z.string().optional(),
    error: z.string().default('')
  })
})

/** A run past its deadline is dead: the engine that started it stopped before it could say so. */
export function toEvaluationRun(event: unknown, now: Date): EvaluationRun | null {
  const parsed = runEvent.safeParse(event)
  if (!parsed.success) {
    return null
  }
  const { type, data } = parsed.data
  const { at, deadline, error: reason } = data
  switch (type) {
    case 'evaluation.started':
      return deadline && Date.parse(deadline) > now.getTime()
        ? { status: 'running', at }
        : { status: 'failed', at, reason: 'The engine stopped before this evaluation finished.' }
    case 'evaluation.failed':
      return { status: 'failed', at, reason }
    case 'evaluation.refused':
      return { status: 'over-budget', at, reason }
    default:
      return null
  }
}

export async function lastRun(
  db: Queryable,
  ticketId: Id,
  now: Date
): Promise<EvaluationRun | null> {
  const [row] = await db.query<{ evaluation_event: unknown }>(
    `SELECT ${EVALUATION_COLUMNS} FROM tickets WHERE id = $1`,
    [ticketId]
  )
  return toEvaluationRun(row?.evaluation_event, now)
}
