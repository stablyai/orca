import { EngineError, type Id, type Queryable } from '../contracts'

export async function isPersonStep(tx: Queryable, ticketId: Id, step: string): Promise<boolean> {
  const found = await tx.query(
    `SELECT 1 FROM tickets t JOIN workflows w ON w.name = t.workflow_name
     WHERE t.id = $1 AND w.steps @> $2::jsonb`,
    [ticketId, JSON.stringify([{ name: step, kind: 'person' }])]
  )
  return found.length > 0
}

/** The pull request to merge, for the approval `a` at a step that only a merge passes. */
export const TO_MERGE = `SELECT f.pr_number FROM tickets t JOIN workflows w ON w.name = t.workflow_name
  JOIN ticket_facts f ON f.ticket_id = t.id
  LEFT JOIN ticket_positions p ON p.ticket_id = t.id
  WHERE t.id = a.ticket_id AND f.pr_number IS NOT NULL
    AND (f.pr_state <> 'merged' OR p.merges_from IS NULL OR f.merged_at > p.merges_from)
    AND w.steps @> jsonb_build_array(jsonb_build_object('name', a.step, 'passesOn', 'merge'))`

/** The dispatcher sends the ticket back itself, under its claim. */
export async function goesBack(tx: Queryable, ticketId: Id, step: string): Promise<boolean> {
  const found = await tx.query(
    `SELECT 1 FROM tickets t JOIN workflows w ON w.name = t.workflow_name,
       jsonb_array_elements(w.steps) s
     WHERE t.id = $1 AND s->>'name' = $2 AND s->>'kind' = 'person' AND s ? 'returnsTo'`,
    [ticketId, step]
  )
  return found.length > 0
}

/** Refuses an answer to a step that only the merge on GitHub passes. */
export async function refuseToMerge(tx: Queryable, approvalId: Id, step: string): Promise<void> {
  const [pull] = await tx.query<{ pr_number: number }>(
    `SELECT m.pr_number FROM approvals a, LATERAL (${TO_MERGE}) m WHERE a.id = $1`,
    [approvalId]
  )
  if (pull) {
    throw new EngineError(
      'invalid',
      `${step} passes when pull request #${pull.pr_number} is merged on GitHub, not by an approval`
    )
  }
}
