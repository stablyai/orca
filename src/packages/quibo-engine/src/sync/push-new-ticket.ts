import type { Queryable } from '../contracts'
import type { Row } from './sync-row'

export async function createTicket(tx: Queryable, ticket: Row): Promise<void> {
  const columns = `id, project_id, title, body, status, priority, version,
    workflow_name, reason, created_at, updated_at`
  // `number` is left out so the central database assigns it. A ticket queued before the hold
  // existed has no `awaiting_launch`.
  await tx.query(
    `INSERT INTO tickets (${columns}, awaiting_launch)
     SELECT ${columns}, coalesce(awaiting_launch, false) FROM jsonb_populate_record(NULL::tickets, $1)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(ticket)]
  )
}
