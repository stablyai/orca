import type { Database, Queryable } from '../contracts'

// Spend, usage, evaluations, doctor runs and machines are kept: they record money spent or work that may still run.
const KEYS = new Map([
  ['tickets', 'id'],
  ['messages', 'id'],
  ['events', 'id'],
  ['goals', 'id'],
  ['milestones', 'id'],
  ['milestone_tickets', 'ticket_id'],
  ['approvals', 'id'],
  ['machine_allowances', 'ticket_id']
])

export type Added = { table_name: string; old_row: unknown; new_row: Record<string, unknown> }

/** Which of these added rows and edited tickets central does not show, newest first. */
export async function missingOnCentral(central: Database, changes: Added[]): Promise<Added[]> {
  const missing: Added[] = []
  for (const change of changes) {
    const key = KEYS.get(change.table_name)
    // An edited ticket goes missing when a runner loses its claim, so pull cannot put it back.
    if ((change.old_row !== null && change.table_name !== 'tickets') || !key) {
      continue
    }
    const found = await central.query(`SELECT 1 FROM ${change.table_name} WHERE ${key} = $1`, [
      change.new_row[key]
    ])
    if (found.length === 0) {
      missing.unshift(change)
    }
  }
  return missing
}

/** Removes refused rows from the local copy. Pull only upserts, so nothing else would. */
export async function discard(tx: Queryable, rows: Added[]): Promise<void> {
  await tx.query("SELECT set_config('quibo.applying', 'on', true)")
  for (const { table_name: table, old_row: before, new_row: row } of rows) {
    const key = KEYS.get(table)
    if (!key) {
      continue
    }
    if (before !== null) {
      await restore(tx, row.id, before)
      continue
    }
    if (table !== 'tickets') {
      await tx.query(`DELETE FROM ${table} WHERE ${key} = $1`, [row[key]])
      continue
    }
    // Later changes may hang rows off a ticket central never had.
    for (const child of [
      'messages',
      'events',
      'approvals',
      'machine_allowances',
      'ticket_facts',
      'ticket_positions'
    ]) {
      await tx.query(`DELETE FROM ${child} WHERE ticket_id = $1`, [row.id])
    }
    await tx.query(
      `DELETE FROM tickets t WHERE id = $1
         AND NOT EXISTS (SELECT 1 FROM spend WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM session_usage WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM ticket_evaluations WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM doctor_runs WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM claims WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM ticket_overrides WHERE ticket_id = t.id)`,
      [row.id]
    )
  }
}

async function restore(tx: Queryable, id: unknown, before: unknown): Promise<void> {
  const columns =
    'title, body, status, priority, workflow_name, reason, project_id, group_id, version'
  await tx.query(
    `UPDATE tickets SET (${columns}, updated_at, awaiting_launch) =
       (SELECT ${columns}, updated_at, coalesce(awaiting_launch, false) FROM jsonb_populate_record(NULL::tickets, $2))
     WHERE id = $1`,
    [id, JSON.stringify(before)]
  )
  // Later edits were made on top of the refused one.
  await tx.query(
    `UPDATE outbox SET old_row = $2 WHERE table_name = 'tickets' AND new_row->>'id' = $1
       AND old_row IS NOT NULL`,
    [id, JSON.stringify(before)]
  )
}
