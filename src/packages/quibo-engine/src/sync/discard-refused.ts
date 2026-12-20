import type { Database, Queryable } from '../contracts'

// Spend, doctor runs and machines are kept: they record money spent or work that may still run.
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

/** Which of these added rows central does not have, newest first. */
export async function missingOnCentral(central: Database, changes: Added[]): Promise<Added[]> {
  const missing: Added[] = []
  for (const change of changes) {
    const key = KEYS.get(change.table_name)
    if (change.old_row !== null || !key) {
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
  for (const { table_name: table, new_row: row } of rows) {
    const key = KEYS.get(table)
    if (!key) {
      continue
    }
    if (table !== 'tickets') {
      await tx.query(`DELETE FROM ${table} WHERE ${key} = $1`, [row[key]])
      continue
    }
    // Later changes may hang rows off a ticket central never had.
    for (const child of ['messages', 'events', 'approvals', 'machine_allowances']) {
      await tx.query(`DELETE FROM ${child} WHERE ticket_id = $1`, [row.id])
    }
    await tx.query(
      `DELETE FROM tickets t WHERE id = $1
         AND NOT EXISTS (SELECT 1 FROM spend WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM doctor_runs WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM claims WHERE ticket_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM ticket_overrides WHERE ticket_id = t.id)`,
      [row.id]
    )
  }
}
