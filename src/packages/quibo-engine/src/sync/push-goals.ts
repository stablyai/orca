import type { Queryable } from '../contracts'
import { lockable } from './locked-row'
import type { SyncConflict } from './push'
import type { Row } from './sync-row'

/** Only `current` and `closed_at` change after creation. */
export async function saveGoal(
  tx: Queryable,
  before: Row | null,
  after: Row
): Promise<SyncConflict[]> {
  const goal = JSON.stringify(after)
  if (!before) {
    await tx.query(
      `INSERT INTO goals SELECT * FROM jsonb_populate_record(NULL::goals, $1)
       ON CONFLICT (id) DO NOTHING`,
      [goal]
    )
    return []
  }
  const goalId = String(after.id)
  const [found] = await tx.query<{ row: Row }>(
    'SELECT to_jsonb(g) AS row FROM goals g WHERE id = $1 FOR UPDATE',
    [goalId]
  )
  const { row } = lockable(found)
  // Open or closed, not the timestamp: its text depends on each database's time zone.
  const closed = (side: Row): boolean => Boolean(side.closed_at)
  if (closed(before) !== closed(after) && closed(row) !== closed(after)) {
    await tx.query('UPDATE goals SET closed_at = $2 WHERE id = $1', [goalId, after.closed_at])
  }
  const [kept, rejected] = [row.current, after.current]
  if (before.current === rejected || kept === rejected) {
    return []
  }
  if (kept !== before.current) {
    return [{ ticketId: null, goalId, field: 'current', kept, rejected }]
  }
  await tx.query('UPDATE goals SET current = $2 WHERE id = $1', [goalId, rejected])
  return []
}

export async function addMilestone(tx: Queryable, milestone: Row): Promise<void> {
  // `position` is left out so the central database assigns it.
  await tx.query(
    `INSERT INTO milestones (id, goal_id, title)
     SELECT id, goal_id, title FROM jsonb_populate_record(NULL::milestones, $1)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(milestone)]
  )
}

export async function linkTicket(
  tx: Queryable,
  before: Row | null,
  after: Row
): Promise<SyncConflict[]> {
  const ticketId = String(after.ticket_id)
  const added = await tx.query(
    `INSERT INTO milestone_tickets (ticket_id, milestone_id) VALUES ($1, $2)
     ON CONFLICT (ticket_id) DO NOTHING RETURNING ticket_id`,
    [ticketId, after.milestone_id]
  )
  if (added.length > 0) {
    return []
  }
  const [current] = await tx.query<{ milestone_id: string }>(
    'SELECT milestone_id FROM milestone_tickets WHERE ticket_id = $1 FOR UPDATE',
    [ticketId]
  )
  const [kept, rejected] = [lockable(current).milestone_id, after.milestone_id]
  if (before?.milestone_id === rejected || kept === rejected) {
    return []
  }
  if (kept !== before?.milestone_id) {
    return [{ ticketId, field: 'milestone_id', kept, rejected }]
  }
  await tx.query('UPDATE milestone_tickets SET milestone_id = $2 WHERE ticket_id = $1', [
    ticketId,
    rejected
  ])
  return []
}
