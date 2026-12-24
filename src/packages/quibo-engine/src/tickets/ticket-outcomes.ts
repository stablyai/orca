import { z } from 'zod'
import {
  EngineError,
  type OutcomeQuery,
  type Queryable,
  type TicketFacts,
  type TicketOutcome
} from '../contracts'
import {
  EVALUATION_COLUMNS,
  toEvaluation,
  toEvaluationRun,
  type EvaluationRow
} from '../evaluations/stored'
import { FACTS_COLUMN, FACTS_JOIN } from './ticket-facts'

const querySchema = z.object({ from: z.iso.datetime().optional() })

type Row = {
  id: string
  closed_at: Date
  started_at: Date | null
  facts: TicketFacts | null
  agents: string[] | null
  models: (string | null)[] | null
  sessions: number
  unknown_sessions: number
  cost: number | null
  evaluation: EvaluationRow | null
  evaluation_event: unknown
}

/** What is recorded about each finished ticket, newest first. */
export async function ticketOutcomes(
  db: Queryable,
  query: OutcomeQuery,
  now: Date
): Promise<TicketOutcome[]> {
  const parsed = querySchema.safeParse(query)
  if (!parsed.success) {
    throw new EngineError('invalid', z.prettifyError(parsed.error))
  }
  const rows = await db.query<Row>(
    `SELECT tickets.id, closed_at, e.started_at, ${FACTS_COLUMN}, u.*, ${EVALUATION_COLUMNS}
     FROM tickets ${FACTS_JOIN}
     CROSS JOIN LATERAL (
       SELECT min(created_at) FILTER (WHERE type = 'claim.claimed') AS started_at,
         max(created_at) FILTER (WHERE type = 'ticket.updated'
           AND data->'changes'->>'status' = 'done') AS done_at
       FROM events WHERE ticket_id = tickets.id
     ) e
     CROSS JOIN LATERAL (SELECT coalesce(e.done_at, tickets.updated_at) AS closed_at) c
     CROSS JOIN LATERAL (
       SELECT array_agg(DISTINCT agent) AS agents, array_agg(DISTINCT model) AS models,
         count(DISTINCT session_uid) AS sessions,
         count(DISTINCT session_uid) FILTER (WHERE unknown IS NOT NULL) AS unknown_sessions,
         sum(cost_usd) AS cost
       FROM session_usage WHERE ticket_id = tickets.id
     ) u
     WHERE tickets.status = 'done' AND tickets.held_by IS NULL AND ($1::timestamptz IS NULL OR closed_at >= $1)
     ORDER BY closed_at DESC, tickets.number DESC`,
    [parsed.data.from ?? null]
  )
  return rows.map((row) => ({
    ticketId: row.id,
    closedAt: row.closed_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    facts: row.facts,
    agents: row.agents ?? [],
    models: row.models ?? [],
    sessions: row.sessions,
    unknownSessions: row.unknown_sessions,
    costUsd: row.cost,
    evaluation: toEvaluation(row.evaluation),
    evaluationRun: toEvaluationRun(row.evaluation_event, now)
  }))
}
