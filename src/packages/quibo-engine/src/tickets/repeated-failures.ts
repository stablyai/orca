import type { Queryable, RepeatedFailure, Timestamp } from '../contracts'
import { scrubText } from '../mcp/redaction'

/** Recovery writes it on a ticket whose run was lost; it is how a lost run is counted. */
export const LEASE_EXPIRED_REASON = 'Queued again after its lease expired'

const ERROR_CHARS = 200

/**
 * Tickets whose runs failed more than once since `from`, worst first. A run failed when the engine
 * moved a running ticket to its owner or lost it. A question to the owner, a rejected gate, a
 * subscription limit and a used-up budget stop a run too, but are not failures.
 */
export async function repeatedFailures(db: Queryable, from: Timestamp): Promise<RepeatedFailure[]> {
  const rows = await db.query<{
    ticket_id: string
    failures: number
    last_failed_at: Date
    last_step: string | null
    last_error: string | null
  }>(
    `WITH moves AS (
       SELECT e.ticket_id, e.sequence, e.created_at AS at, e.author->>'kind' AS author,
         e.data->'changes'->>'status' AS status,
         coalesce(e.data->'changes'->>'reason', '') AS reason,
         lag(e.data->'changes'->>'status') OVER ticket AS status_before,
         lag(e.created_at) OVER ticket AS at_before
       FROM events e
       WHERE e.type = 'ticket.updated' AND e.data->'changes'->>'status' IS NOT NULL
         AND e.ticket_id IN (
           SELECT ticket_id FROM events WHERE type = 'ticket.updated' AND created_at >= $1)
       WINDOW ticket AS (PARTITION BY e.ticket_id ORDER BY e.sequence)
     ), failures AS (
       SELECT m.*, (
         SELECT u.step FROM session_usage u
         WHERE u.ticket_id = m.ticket_id AND u.recorded_at BETWEEN m.at_before AND m.at
         ORDER BY u.recorded_at DESC LIMIT 1) AS step
       FROM moves m
       WHERE m.at >= $1 AND m.author <> 'person'
         AND ((m.status = 'needs-owner'
             AND (m.status_before = 'running' OR m.reason LIKE 'The run failed: %')
             AND m.reason NOT LIKE 'The % budget is used up: %')
           OR (m.status = 'open' AND m.reason = $2))
         AND NOT EXISTS (
           SELECT 1 FROM messages q
           WHERE q.ticket_id = m.ticket_id AND q.created_at BETWEEN m.at_before AND m.at
             AND q.body LIKE 'The agent needs input:%')
     )
     SELECT ticket_id, count(*) AS failures, max(at) AS last_failed_at,
       (array_agg(step ORDER BY sequence DESC))[1] AS last_step,
       (array_agg(reason ORDER BY sequence DESC))[1] AS last_error
     FROM failures GROUP BY ticket_id HAVING count(*) > 1
     ORDER BY failures DESC, last_failed_at DESC`,
    [from, LEASE_EXPIRED_REASON]
  )
  return rows.map((row) => ({
    ticketId: row.ticket_id,
    failures: row.failures,
    lastFailedAt: row.last_failed_at.toISOString(),
    lastStep: row.last_step,
    // Older engines stored reasons uncleaned.
    lastError: scrubText((row.last_error ?? '').split('\n')[0], ERROR_CHARS) || null
  }))
}
