import type { Id, Queryable } from '../contracts'
import type { SyncConflict } from './push'
import { ticketPosition } from './push-position'

type Row = Record<string, unknown>
export type RecordTable =
  | 'machines'
  | 'approvals'
  | 'machine_allowances'
  | 'budgets'
  | 'spend'
  | 'session_usage'
  | 'doctor_runs'
  | 'doctor_settings'
  | 'ticket_facts'
  | 'ticket_evaluations'
  | 'ticket_positions'

const idOf = (value: unknown): Id | null => (typeof value === 'string' ? value : null)

/** `$n` read as a row of `table`, so values compare as the database types, not as JSON text. */
const record = (table: string, n = 1): string => `jsonb_populate_record(NULL::${table}, $${n})`

const tuple = (alias: string, columns: string[]): string =>
  `ROW(${columns.map((column) => `${alias}.${column}`).join(', ')})`

/** Central's row with the same key, and whether it already says what `row` says. */
async function held(
  tx: Queryable,
  table: RecordTable,
  match: string[],
  columns: string[],
  row: Row
): Promise<{ row: Row; same: boolean } | undefined> {
  const [found] = await tx.query<{ row: Row; same: boolean }>(
    `SELECT to_jsonb(t) AS row,
       ${tuple('t', columns)} IS NOT DISTINCT FROM ${tuple('x', columns)} AS same
     FROM ${table} t, ${record(table)} x
     WHERE ${tuple('t', match)} IS NOT DISTINCT FROM ${tuple('x', match)}`,
    [JSON.stringify(row)]
  )
  return found
}

async function insert(tx: Queryable, table: RecordTable, row: Row): Promise<boolean> {
  const added = await tx.query(
    `INSERT INTO ${table} SELECT * FROM ${record(table)} ON CONFLICT DO NOTHING RETURNING 1 AS ok`,
    [JSON.stringify(row)]
  )
  return added.length > 0
}

/** Writes `columns` only while central's `guard` columns still read as this machine last saw them. */
async function change(
  tx: Queryable,
  table: RecordTable,
  { match, guard, columns }: { match: string[]; guard: string[]; columns: string[] },
  before: Row,
  after: Row
): Promise<boolean> {
  const changed = await tx.query(
    `UPDATE ${table} t SET ${columns.map((column) => `${column} = x.${column}`).join(', ')}
     FROM ${record(table, 1)} x, ${record(table, 2)} o
     WHERE ${tuple('t', match)} IS NOT DISTINCT FROM ${tuple('x', match)}
       AND ${tuple('t', guard)} IS NOT DISTINCT FROM ${tuple('o', guard)}
     RETURNING 1 AS ok`,
    [JSON.stringify(after), JSON.stringify(before)]
  )
  return changed.length > 0
}

async function approval(tx: Queryable, before: Row | null, after: Row): Promise<SyncConflict[]> {
  if (!before) {
    // Always asked as pending; a second pending request for the same step is dropped.
    await tx.query(
      `INSERT INTO approvals (id, ticket_id, step, requested_at, approver, claim_number, round)
       SELECT id, ticket_id, step, requested_at, approver, claim_number, round
       FROM ${record('approvals')}
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(after)]
    )
  } else if (after.decision === 'pending') {
    // A later run took the request over; its rule only ever gets stricter.
    await tx.query(
      `UPDATE approvals t SET approver = coalesce(t.approver, x.approver),
         claim_number = greatest(t.claim_number, x.claim_number),
         round = greatest(t.round, x.round)
       FROM ${record('approvals')} x WHERE t.id = x.id AND t.decision = 'pending'`,
      [JSON.stringify(after)]
    )
  }
  if (after.decision === 'pending') {
    return []
  }
  const columns = ['decision', 'decided_by', 'decided_at', 'decided_by_kind', 'note']
  const pending = { ...after, decision: 'pending' }
  // Asked again since, so this answers an earlier round.
  const guard = ['decision', 'round']
  if (await change(tx, 'approvals', { match: ['id'], guard, columns }, pending, after)) {
    return []
  }
  const current = await held(tx, 'approvals', ['id'], ['decision'], after)
  return current?.same
    ? []
    : [
        {
          ticketId: idOf(after.ticket_id),
          field: 'approval',
          kept: current?.row.decision ?? null,
          rejected: after.decision
        }
      ]
}

async function budget(tx: Queryable, before: Row | null, after: Row): Promise<SyncConflict[]> {
  const match = ['scope_kind', 'scope_id']
  const columns = ['tiers', 'limit_amount']
  const written = before
    ? await change(tx, 'budgets', { match, guard: columns, columns }, before, after)
    : await insert(tx, 'budgets', after)
  if (written) {
    return []
  }
  const current = await held(tx, 'budgets', match, columns, after)
  return current?.same
    ? []
    : [
        {
          ticketId: after.scope_kind === 'ticket' ? idOf(after.scope_id) : null,
          field: 'budget',
          kept: current?.row ?? null,
          rejected: after
        }
      ]
}

async function allowance(tx: Queryable, before: Row | null, after: Row): Promise<SyncConflict[]> {
  const match = ['ticket_id']
  const guard = ['machine_id', 'allowed_at']
  const columns = ['machine_id', 'allowed_by', 'allowed_at', 'used_at']
  if (!before && (await insert(tx, 'machine_allowances', after))) {
    return []
  }
  let current = await held(tx, 'machine_allowances', match, guard, after)
  // A spent allowance gives way to a new one.
  const seen = before ?? (current?.row.used_at ? current.row : null)
  if (seen && (await change(tx, 'machine_allowances', { match, guard, columns }, seen, after))) {
    return []
  }
  current = await held(tx, 'machine_allowances', match, guard, after)
  return current?.same
    ? []
    : [
        {
          ticketId: idOf(after.ticket_id),
          field: 'machine_allowance',
          kept: current?.row.machine_id ?? null,
          rejected: after.machine_id
        }
      ]
}

async function doctorRun(tx: Queryable, before: Row | null, after: Row): Promise<SyncConflict[]> {
  const match = ['ticket_id', 'case_key']
  if (before) {
    const running = { ...after, state: 'running' }
    const finish = { match, guard: ['state'], columns: ['state'] }
    if (await change(tx, 'doctor_runs', finish, running, after)) {
      return []
    }
  }
  // A finished run whose start was refused here is still recorded.
  if (await insert(tx, 'doctor_runs', after)) {
    return []
  }
  const current = await held(tx, 'doctor_runs', match, ['state'], after)
  // No row with this key: another run is already going on the ticket.
  return current?.same
    ? []
    : [
        {
          ticketId: idOf(after.ticket_id),
          field: 'doctor_run',
          kept: current?.row.state ?? 'running',
          rejected: after.case_key
        }
      ]
}

/** The cap is one row for everyone, so the first to reach central wins. */
async function doctorSettings(
  tx: Queryable,
  before: Row | null,
  after: Row
): Promise<SyncConflict[]> {
  const match = ['singleton']
  const columns = ['max_concurrent', 'max_per_window', 'window_minutes']
  const written = before
    ? await change(tx, 'doctor_settings', { match, guard: columns, columns }, before, after)
    : await insert(tx, 'doctor_settings', after)
  if (written) {
    return []
  }
  const current = await held(tx, 'doctor_settings', match, columns, after)
  return current?.same
    ? []
    : [{ ticketId: null, field: 'doctor_settings', kept: current?.row ?? null, rejected: after }]
}

async function machine(tx: Queryable, before: Row | null, after: Row): Promise<void> {
  if (!before) {
    await insert(tx, 'machines', after)
    return
  }
  // "Run agents" travels as its toggle event; a late heartbeat must not undo a newer one.
  const columns = [
    'name',
    'last_seen_at',
    'version',
    'secret_names',
    'blocked_reason',
    'max_concurrent'
  ]
  await tx.query(
    `UPDATE machines t SET ${columns.map((column) => `${column} = x.${column}`).join(', ')}
     FROM ${record('machines', 1)} x, ${record('machines', 2)} o
     WHERE t.id = x.id AND ${tuple('x', columns)} IS DISTINCT FROM ${tuple('o', columns)}
       AND (t.last_seen_at IS NULL OR x.last_seen_at >= t.last_seen_at)`,
    [JSON.stringify(after), JSON.stringify(before)]
  )
  // Apart from the heartbeat, which a computer without agents never sends.
  if (after.last_connected_at && after.last_connected_at !== before.last_connected_at) {
    await tx.query(
      'UPDATE machines SET last_connected_at = GREATEST(last_connected_at, $2::timestamptz) WHERE id = $1',
      [after.id, after.last_connected_at]
    )
  }
}

async function spend(tx: Queryable, row: Row): Promise<void> {
  // `id` is left to central.
  await tx.query(
    `INSERT INTO spend (ticket_id, machine_id, amount, at, uid)
     SELECT ticket_id, machine_id, amount, at, uid FROM ${record('spend')}
     ON CONFLICT (uid) DO NOTHING`,
    [JSON.stringify(row)]
  )
}

/** Every computer reads the same GitHub, so the newest answer wins; the source link has no other origin. */
async function ticketFacts(tx: Queryable, row: Row): Promise<void> {
  const columns = Object.keys(row).filter((key) => key !== 'ticket_id' && key !== 'source_url')
  await tx.query(
    `INSERT INTO ticket_facts AS t SELECT * FROM ${record('ticket_facts')}
     ON CONFLICT (ticket_id) DO UPDATE SET
       source_url = coalesce(t.source_url, EXCLUDED.source_url),
       ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}
     WHERE t.checked_at IS NULL OR EXCLUDED.checked_at >= t.checked_at`,
    [JSON.stringify(row)]
  )
}

async function send(
  tx: Queryable,
  table: RecordTable,
  before: Row | null,
  after: Row
): Promise<SyncConflict[]> {
  switch (table) {
    case 'approvals':
      return approval(tx, before, after)
    case 'budgets':
      return budget(tx, before, after)
    case 'machine_allowances':
      return allowance(tx, before, after)
    case 'doctor_runs':
      return doctorRun(tx, before, after)
    case 'doctor_settings':
      return doctorSettings(tx, before, after)
    case 'machines':
      await machine(tx, before, after)
      return []
    case 'spend':
      await spend(tx, after)
      return []
    case 'session_usage':
    case 'ticket_evaluations':
      await insert(tx, table, after)
      return []
    case 'ticket_facts':
      await ticketFacts(tx, after)
      return []
    case 'ticket_positions':
      await ticketPosition(tx, after)
      return []
  }
}

/** Rolls back what central's row security rejects, so a lowered role never wedges the outbox. */
export async function unlessRefused<T>(
  tx: Queryable,
  run: () => Promise<T>,
  refused: () => T | Promise<T>
): Promise<T> {
  await tx.query('SAVEPOINT refusable')
  try {
    const result = await run()
    await tx.query('RELEASE SAVEPOINT refusable')
    return result
  } catch (error) {
    // 23503: the row hangs off one central refused earlier, so it can never be sent.
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== '42501' && code !== '23503') {
      throw error
    }
    await tx.query('ROLLBACK TO SAVEPOINT refusable')
    return refused()
  }
}

export async function pushRecord(
  tx: Queryable,
  table: RecordTable,
  before: Row | null,
  after: Row
): Promise<SyncConflict[]> {
  return unlessRefused(
    tx,
    () => send(tx, table, before, after),
    () => [{ ticketId: idOf(after.ticket_id), field: table, kept: null, rejected: after }]
  )
}
