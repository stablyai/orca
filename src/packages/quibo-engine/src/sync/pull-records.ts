import type { Id, Queryable } from '../contracts'

type Row = Record<string, unknown>
export type Records = {
  machines: Row[]
  budgets: Row[]
  approvals: Row[]
  allowances: Row[]
  doctorRuns: Row[]
  doctorSettings: Row[]
  spend: Row[]
  usage: Row[]
  facts: Row[]
  evaluations: Row[]
  positions: Row[]
}

export const RECORD_TABLES =
  'machines, budgets, approvals, machine_allowances, doctor_runs, doctor_settings, ticket_facts, ticket_positions'

export async function readRecords(tx: Queryable, ticketIds: (Id | null)[]): Promise<Records> {
  const all = async (from: string, params?: unknown[]): Promise<Row[]> => {
    const found = await tx.query<{ row: Row }>(`SELECT to_jsonb(t) AS row FROM ${from}`, params)
    return found.map(({ row }) => row)
  }
  return {
    machines: await all('machines t'),
    budgets: await all('budgets t'),
    // Decided first, so a step's old request is closed before its new pending one arrives.
    approvals: await all(`approvals t ORDER BY decision = 'pending'`),
    allowances: await all('machine_allowances t'),
    // A running run stays on its own computer: a restart here marks running ones failed.
    doctorRuns: await all(`doctor_runs t WHERE state <> 'running'`),
    doctorSettings: await all('doctor_settings t'),
    spend: await all('spend t WHERE ticket_id = ANY($1) ORDER BY id', [ticketIds]),
    usage: await all('session_usage t WHERE ticket_id = ANY($1) ORDER BY uid', [ticketIds]),
    facts: await all('ticket_facts t WHERE ticket_id = ANY($1)', [ticketIds]),
    evaluations: await all('ticket_evaluations t WHERE ticket_id = ANY($1) ORDER BY uid', [
      ticketIds
    ]),
    positions: await all('ticket_positions t WHERE ticket_id = ANY($1)', [ticketIds])
  }
}

/** Rows with an unsent local write stay as they are until it is pushed. */
async function copy(
  tx: Queryable,
  table: string,
  { key, skip = [], ticket }: { key: string[]; skip?: string[]; ticket?: boolean },
  copies: Row[]
): Promise<void> {
  if (copies.length === 0) {
    return
  }
  const updated = Object.keys(copies[0]).filter(
    (column) => !key.includes(column) && !skip.includes(column)
  )
  const unsent = key.map(
    (column) => `o.new_row->>'${column}' IS NOT DISTINCT FROM r.${column}::text`
  )
  await tx.query(
    `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1) r
     WHERE NOT EXISTS (
       SELECT 1 FROM outbox o WHERE o.table_name = '${table}' AND ${unsent.join(' AND ')}
     )
     ${ticket ? 'AND EXISTS (SELECT 1 FROM tickets WHERE id = r.ticket_id)' : ''}
     ON CONFLICT (${key.join(', ')}) DO UPDATE SET
     ${updated.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}`,
    [JSON.stringify(copies)]
  )
}

export async function writeRecords(tx: Queryable, records: Records): Promise<void> {
  // `run_agents` belongs to pullRunAgents, which also drops the machine's tokens.
  await copy(tx, 'machines', { key: ['id'], skip: ['run_agents'] }, records.machines)
  await copy(tx, 'budgets', { key: ['scope_kind', 'scope_id'] }, records.budgets)
  // A budget central refused must not keep limiting this computer alone.
  await tx.query(
    `DELETE FROM budgets b
     WHERE NOT EXISTS (
       SELECT 1 FROM jsonb_populate_recordset(NULL::budgets, $1) r
       WHERE r.scope_kind = b.scope_kind AND r.scope_id IS NOT DISTINCT FROM b.scope_id
     ) AND NOT EXISTS (
       SELECT 1 FROM outbox o WHERE o.table_name = 'budgets'
         AND o.new_row->>'scope_kind' = b.scope_kind::text
         AND o.new_row->>'scope_id' IS NOT DISTINCT FROM b.scope_id
     )`,
    [JSON.stringify(records.budgets)]
  )
  // A pending request central never took would block central's one for the same step.
  await tx.query(
    `DELETE FROM approvals a
     USING jsonb_populate_recordset(NULL::approvals, $1) r
     WHERE a.decision = 'pending' AND a.ticket_id = r.ticket_id AND a.step = r.step
       AND a.id NOT IN (SELECT id FROM jsonb_populate_recordset(NULL::approvals, $1))
       AND NOT EXISTS (
         SELECT 1 FROM outbox o WHERE o.table_name = 'approvals' AND o.new_row->>'id' = a.id
       )`,
    [JSON.stringify(records.approvals)]
  )
  // An unsent request holds its step's one pending slot.
  const waiting = await tx.query<{ step: string }>(
    `SELECT (new_row->>'ticket_id') || ' ' || (new_row->>'step') AS step
     FROM outbox WHERE table_name = 'approvals'`
  )
  const steps = new Set(waiting.map((row) => row.step))
  await copy(
    tx,
    'approvals',
    { key: ['id'], ticket: true },
    records.approvals.filter(
      (row) => row.decision !== 'pending' || !steps.has([row.ticket_id, row.step].join(' '))
    )
  )
  await copy(tx, 'machine_allowances', { key: ['ticket_id'], ticket: true }, records.allowances)
  await copy(tx, 'ticket_facts', { key: ['ticket_id'], ticket: true }, records.facts)
  await copy(tx, 'ticket_positions', { key: ['ticket_id'], ticket: true }, records.positions)
  await copy(
    tx,
    'doctor_runs',
    { key: ['ticket_id', 'case_key'], ticket: true },
    records.doctorRuns
  )
  await copy(tx, 'doctor_settings', { key: ['singleton'] }, records.doctorSettings)
  // Central never deletes the cap, so one it does not have was refused there.
  if (records.doctorSettings.length === 0) {
    await tx.query(
      `DELETE FROM doctor_settings
       WHERE NOT EXISTS (SELECT 1 FROM outbox WHERE table_name = 'doctor_settings')`
    )
  }
  await tx.query(
    `INSERT INTO spend (ticket_id, machine_id, amount, at, uid)
     SELECT ticket_id, machine_id, amount, at, uid
     FROM jsonb_populate_recordset(NULL::spend, $1)
     ON CONFLICT (uid) DO NOTHING`,
    [JSON.stringify(records.spend)]
  )
  await tx.query(
    `INSERT INTO session_usage SELECT * FROM jsonb_populate_recordset(NULL::session_usage, $1)
     ON CONFLICT (uid) DO NOTHING`,
    [JSON.stringify(records.usage)]
  )
  await tx.query(
    `INSERT INTO ticket_evaluations
     SELECT * FROM jsonb_populate_recordset(NULL::ticket_evaluations, $1)
     ON CONFLICT (uid) DO NOTHING`,
    [JSON.stringify(records.evaluations)]
  )
}
