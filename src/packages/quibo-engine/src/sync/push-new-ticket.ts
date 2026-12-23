import type { Queryable } from '../contracts'
import type { Row } from './sync-row'

export async function createTicket(tx: Queryable, ticket: Row): Promise<void> {
  const columns = `id, project_id, title, body, status, priority, version,
    workflow_name, reason, created_at, updated_at`
  // `number` is left out so the central database assigns it. A ticket queued by an older version
  // has no `awaiting_launch` or `internal`.
  await tx.query(
    `INSERT INTO tickets (${columns}, assigned_to, awaiting_launch, internal)
     SELECT ${columns}, assigned_to, coalesce(awaiting_launch, false), coalesce(internal, false)
     FROM jsonb_populate_record(NULL::tickets, $1)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(ticket)]
  )
}
