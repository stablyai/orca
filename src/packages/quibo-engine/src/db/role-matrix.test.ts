import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import { createEventStore, createMemberService } from '../tickets'
import { createTemporaryDatabase, type TemporaryDatabase } from './__fixtures__/temporary-database'

// Columns of the Security matrix in docs/quibo/ORGS-ENGINE-DESIGN.md.
const ROLES = { O: 'owner', A: 'admin', M: 'member', V: 'viewer', R: 'cloud-runner' } as const
type Letter = keyof typeof ROLES
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ROLES is a literal, so its keys are exactly Letter.
const LETTERS = Object.keys(ROLES) as Letter[]

const PERSON = (login: string) => `'{"kind":"person","memberId":"${login}"}'`
const event = (ticket: string, type: string, me: string) =>
  `INSERT INTO events (id, sequence, ticket_id, author, type, data)
   VALUES ('probe', 1000, '${ticket}', ${PERSON(me)}, '${type}', '{"machineId":"m-${me}"}')`

/** Who may run each statement. `me` is the login's member id; `m-me` is its own machine. */
const WRITES: Record<string, [string, (me: string) => string]> = {
  'members add': ['OA', () => `INSERT INTO members (id, name, role) VALUES ('n', 'N', 'member')`],
  'members add an owner': [
    'O',
    () => `INSERT INTO members (id, name, role) VALUES ('n', 'N', 'owner')`
  ],
  'members change': ['OA', () => `UPDATE members SET name = 'x' WHERE id = 'other'`],
  'members delete': ['', () => `DELETE FROM members WHERE id = 'other'`],
  'projects add': ['OA', () => `INSERT INTO projects (id, name) VALUES ('n', 'N')`],
  'projects change': ['OA', () => `UPDATE projects SET name = 'x'`],
  'workflows add': ['OA', () => `INSERT INTO workflows (name) VALUES ('n')`],
  'workflows change': ['OA', () => `UPDATE workflows SET disabled = true`],
  'definitions add': [
    'OA',
    () => `INSERT INTO definitions (kind, name, content, updated_at)
           VALUES ('skill', 'n', '{}', now())`
  ],
  'definitions change': ['OA', () => `UPDATE definitions SET disabled = true`],
  'budgets add': [
    'OA',
    () => `INSERT INTO budgets (scope_kind, scope_id, limit_amount) VALUES ('project', 'p', 1)`
  ],
  'budgets change': ['OA', () => `UPDATE budgets SET limit_amount = 9`],
  'goals add': [
    'OA',
    () => `INSERT INTO goals (id, title, metric, target, budget, deadline, created_at)
           VALUES ('n', 'N', 'm', 1, 1, now(), now())`
  ],
  'goals change': ['OA', () => `UPDATE goals SET title = 'x'`],
  'milestones add': [
    'OA',
    () => `INSERT INTO milestones (id, goal_id, title, position) VALUES ('n', 'g', 'N', 2)`
  ],
  'milestone_tickets add': [
    'OA',
    () => `INSERT INTO milestone_tickets (ticket_id, milestone_id) VALUES ('t2', 'ms')`
  ],
  'doctor_settings change': ['OA', () => `UPDATE doctor_settings SET max_concurrent = 9`],
  'auto_start_settings change': ['OA', () => `UPDATE auto_start_settings SET enabled = true`],
  'tickets add': [
    'OAM',
    () => `INSERT INTO tickets (id, number, project_id, title) VALUES ('n', 99, 'p', 'N')`
  ],
  'tickets change the claimed one': ['OAMR', () => `UPDATE tickets SET body = 'x' WHERE id = 't1'`],
  'tickets change another': ['OAM', () => `UPDATE tickets SET body = 'x' WHERE id = 't2'`],
  'tickets delete': ['', () => `DELETE FROM tickets WHERE id = 't2'`],
  'messages add on the claimed ticket': [
    'OAMR',
    (me) => `INSERT INTO messages (id, ticket_id, author_id, body) VALUES ('n', 't1', '${me}', 'b')`
  ],
  'messages add on another': [
    'OAM',
    (me) => `INSERT INTO messages (id, ticket_id, author_id, body) VALUES ('n', 't2', '${me}', 'b')`
  ],
  'events comment on the claimed ticket': ['OAMR', (me) => event('t1', 'ticket.commented', me)],
  'events comment on another': ['OAM', (me) => event('t2', 'ticket.commented', me)],
  'events approval decision': ['OAM', (me) => event('t1', 'approval.decided', me)],
  'events ticket deletion': ['OAM', (me) => event('t1', 'ticket.deleted', me)],
  // A demoted person's offline work is still recorded as refused.
  'events refused offline change': ['OAMVR', (me) => event('t1', 'ticket.conflict', me)],
  'events change': ['', () => `UPDATE events SET type = 'x'`],
  'events delete': ['', () => `DELETE FROM events`],
  'applied_changes add': ['OAMVR', () => `INSERT INTO applied_changes (id) VALUES ('n')`],
  'approvals request': [
    'OAM',
    () => `INSERT INTO approvals (id, ticket_id, step) VALUES ('n', 't1', 'next')`
  ],
  'approvals decide': [
    'OAM',
    (me) => `UPDATE approvals SET decision = 'approved', decided_by = '${me}',
             decided_by_kind = 'person', decided_at = now() WHERE id = 'ap'`
  ],
  'machines register own': [
    'OAMR',
    (me) => `INSERT INTO machines (id, owner_id, name, kind) VALUES ('n', '${me}', 'N', 'cloud')`
  ],
  "machines change another's": ['', () => `UPDATE machines SET name = 'x' WHERE id = 'm-other'`],
  'claims add': [
    'OAM',
    (me) => `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
             VALUES ('t2', 'm-${me}', 'l', 1, now() + interval '1 hour')`
  ],
  "claims take over another's": [
    '',
    (me) => `UPDATE claims SET machine_id = 'm-${me}' WHERE ticket_id = 't3'`
  ],
  'ticket_overrides add': [
    'OA',
    () => `INSERT INTO ticket_overrides (ticket_id, runner) VALUES ('t2', '{}')`
  ],
  'machine_allowances add': [
    'OA',
    () => `INSERT INTO machine_allowances (ticket_id, machine_id) VALUES ('t2', 'm-other')`
  ],
  'spend add on the claimed ticket': [
    'OAMR',
    (me) => `INSERT INTO spend (ticket_id, machine_id, amount) VALUES ('t1', 'm-${me}', 1)`
  ],
  'session_usage add on the claimed ticket': [
    'OAMR',
    (me) => `INSERT INTO session_usage (uid, session_uid, ticket_id, machine_id, claim_number, step,
               runner, agent, unknown)
             VALUES ('n', 'n', 't1', 'm-${me}', 1, 'run', 'orca', 'claude', 'no-session')`
  ],
  "session_usage add for another's machine": [
    '',
    () => `INSERT INTO session_usage (uid, session_uid, ticket_id, machine_id, claim_number, step,
             runner, agent, unknown)
           VALUES ('n', 'n', 't1', 'm-other', 1, 'run', 'orca', 'claude', 'no-session')`
  ],
  'ticket_facts add on another ticket': [
    'OAM',
    () => `INSERT INTO ticket_facts (ticket_id) VALUES ('t2')`
  ],
  'ticket_facts change the claimed one': [
    'OAMR',
    () => `UPDATE ticket_facts SET branch = 'x' WHERE ticket_id = 't1'`
  ],
  'ticket_positions add on the claimed one': [
    'OAMR',
    (
      me
    ) => `INSERT INTO ticket_positions VALUES ('t1', 'w', 's', 0, false, 1, 0, NULL, 0, 1, 1, 'm-${me}')
             ON CONFLICT (ticket_id) DO UPDATE SET revision = 2, machine_id = excluded.machine_id`
  ],
  'ticket_positions add on another ticket': [
    'OAM',
    (me) =>
      `INSERT INTO ticket_positions VALUES ('t2', 'w', 's', 0, false, 1, 0, NULL, 0, 1, 1, 'm-${me}')`
  ],
  "ticket_positions change for another's machine": [
    '',
    () => `UPDATE ticket_positions SET revision = 9, machine_id = 'm-other' WHERE ticket_id = 't1'`
  ],
  'ticket_evaluations add': [
    'OAM',
    (me) => `INSERT INTO ticket_evaluations VALUES ('n', 't1', 'm-${me}', 1, repeat('a', 40), NULL,
             NULL, '[]', 's', false, now())`
  ],
  "ticket_evaluations add for another's machine": [
    '',
    () => `INSERT INTO ticket_evaluations VALUES ('n', 't1', 'm-other', 1, repeat('a', 40), NULL,
           NULL, '[]', 's', false, now())`
  ],
  'doctor_runs add': [
    'OAM',
    () => `INSERT INTO doctor_runs (ticket_id, case_key, state, started_at)
           VALUES ('t2', 'k', 'running', now())`
  ]
}

/** Tables no member login may write at all. */
const ENGINE_ONLY = {
  connections: `DELETE FROM connections`,
  central_events: `INSERT INTO central_events VALUES ('n', 1)`,
  database_identity: `UPDATE database_identity SET id = 'x'`,
  environments: `DELETE FROM environments`,
  event_counter: `UPDATE event_counter SET last_sequence = 0`,
  library_entries: `DELETE FROM library_entries`,
  machine_owner_keys: `DELETE FROM machine_owner_keys`,
  machine_tokens: `DELETE FROM machine_tokens`,
  member_logins: `DELETE FROM member_logins`,
  outbox: `DELETE FROM outbox`,
  pending_launches: `INSERT INTO pending_launches (ticket_id) VALUES ('t2')`,
  phase_environments: `DELETE FROM phase_environments`,
  run_environments: `DELETE FROM run_environments`,
  schema_migrations: `DELETE FROM schema_migrations`,
  sync_state: `INSERT INTO sync_state (org_id) VALUES ('x')`,
  vault_secrets: `DELETE FROM vault_secrets`
}

/** Who sees at least one row. The runner's own rows are those of its ticket t1. */
const READS: Record<string, string> = {
  applied_changes: 'OAMVR',
  connections: '',
  environments: '',
  approvals: 'OAMV',
  auto_start_settings: 'OAMV',
  budgets: 'OAMV',
  central_events: '',
  claims: 'OAMVR',
  database_identity: 'OAMVR',
  definitions: 'OAMV',
  doctor_runs: 'OAMV',
  doctor_settings: 'OAMV',
  event_counter: '',
  events: 'OAMVR',
  goals: 'OAMV',
  library_entries: '',
  machine_allowances: 'OAMV',
  machine_owner_keys: '',
  machine_tokens: '',
  machines: 'OAMVR',
  member_logins: '',
  members: 'OAMVR',
  messages: 'OAMVR',
  milestone_tickets: 'OAMV',
  milestones: 'OAMV',
  outbox: '',
  pending_launches: '',
  phase_environments: '',
  projects: 'OAMVR',
  run_environments: '',
  schema_migrations: 'OAMVR',
  session_usage: 'OAMV',
  spend: 'OAMV',
  // Empty centrally: a row marks a member's local database.
  sync_state: '',
  ticket_evaluations: 'OAMV',
  ticket_facts: 'OAMVR',
  ticket_positions: 'OAMVR',
  ticket_overrides: 'OAMVR',
  tickets: 'OAMVR',
  vault_secrets: '',
  workflows: 'OAMV'
}

const SEED = `
  INSERT INTO projects (id, name) VALUES ('p', 'P');
  INSERT INTO workflows (name) VALUES ('w');
  INSERT INTO tickets (id, number, project_id, title) VALUES
    ('t1', 1, 'p', 'claimed'), ('t2', 2, 'p', 'free'), ('t3', 3, 'p', 'claimed elsewhere');
  INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at) VALUES
    ('t1', 'm-R', 'l1', 1, now() + interval '1 hour'),
    ('t3', 'm-other', 'l3', 1, now() + interval '1 hour');
  INSERT INTO messages (id, ticket_id, body) VALUES ('msg', 't1', 'b');
  INSERT INTO events (id, sequence, ticket_id, author, type) VALUES
    ('e', 1, 't1', '{}', 'ticket.created');
  INSERT INTO ticket_overrides (ticket_id, runner) VALUES ('t1', '{}');
  INSERT INTO approvals (id, ticket_id, step) VALUES ('ap', 't1', 'ship');
  INSERT INTO machine_allowances (ticket_id, machine_id) VALUES ('t1', 'm-R');
  INSERT INTO machine_owner_keys (machine_id, public_key) VALUES ('m-R', 'k');
  INSERT INTO machine_tokens (machine_id, token_hash) VALUES ('m-R', 'h');
  INSERT INTO budgets (scope_kind, limit_amount) VALUES ('global', 1);
  INSERT INTO spend (ticket_id, machine_id, amount) VALUES ('t3', 'm-other', 5);
  INSERT INTO session_usage (uid, session_uid, ticket_id, machine_id, claim_number, step, runner,
    agent, unknown) VALUES ('u', 'u', 't3', 'm-other', 1, 'run', 'orca', 'claude', 'no-session');
  INSERT INTO doctor_runs VALUES ('t1', 'k', 'running', now());
  INSERT INTO auto_start_settings (enabled) VALUES (false);
  INSERT INTO ticket_facts (ticket_id) VALUES ('t1'), ('t3');
  INSERT INTO ticket_positions VALUES
    ('t1', 'w', 's', 0, false, 1, 0, NULL, 0, 1, 1, 'm-R'),
    ('t3', 'w', 's', 0, false, 1, 0, NULL, 0, 1, 1, 'm-other');
  INSERT INTO ticket_evaluations VALUES
    ('v', 't3', 'm-other', 1, repeat('a', 40), NULL, NULL, '[]', 's', false, now());
  INSERT INTO definitions (kind, name, content, updated_at) VALUES ('skill', 'd', '{}', now());
  INSERT INTO goals (id, title, metric, target, budget, deadline, created_at)
    VALUES ('g', 'G', 'm', 1, 1, now(), now());
  INSERT INTO milestones (id, goal_id, title, position) VALUES ('ms', 'g', 'M', 1);
  INSERT INTO milestone_tickets (ticket_id, milestone_id) VALUES ('t1', 'ms');
  INSERT INTO applied_changes (id) VALUES ('a');
  INSERT INTO doctor_settings (max_concurrent, max_per_window, window_minutes) VALUES (1, 1, 1);
  INSERT INTO messages (id, ticket_id, body) VALUES ('msg3', 't3', 'b');
  INSERT INTO events (id, sequence, ticket_id, author, type) VALUES
    ('e3', 2, 't3', '{}', 'ticket.created');
  INSERT INTO ticket_overrides (ticket_id, runner) VALUES ('t3', '{}');
  INSERT INTO approvals (id, ticket_id, step) VALUES ('ap3', 't3', 'ship');
  INSERT INTO machine_allowances (ticket_id, machine_id) VALUES ('t3', 'm-other');
  INSERT INTO doctor_runs VALUES ('t3', 'k', 'running', now());
  INSERT INTO milestone_tickets (ticket_id, milestone_id) VALUES ('t3', 'ms');
`

describe.skipIf(!process.env[TEST_DSN_ENV])('the role matrix in the database itself', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: beforeAll fills every letter before any test reads it.
  const clients = {} as Record<Letter, Client>
  const logins: string[] = []
  let temp: TemporaryDatabase

  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('other', 'other', 'member')`)
    for (const [id, role] of Object.entries(ROLES)) {
      await temp.db.query('INSERT INTO members (id, name, role) VALUES ($1, $1, $2)', [id, role])
    }
    for (const id of [...LETTERS, 'other']) {
      await temp.db.query(
        `INSERT INTO machines (id, owner_id, name, kind) VALUES ('m-' || $1, $1, $1, 'cloud')`,
        [id]
      )
    }
    await temp.db.query(SEED)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createLogin reads only these
    const context = {
      db: temp.db,
      clock: { now: () => new Date('2026-01-01T00:00:00Z') }
    } as EngineContext
    context.events = createEventStore(context)
    const owner: Actor = { kind: 'person', memberId: 'O', machineId: null, role: 'owner' }
    for (const id of LETTERS) {
      const { login, password } = await createMemberService(context).createLogin(owner, id)
      logins.push(login)
      const url = new URL(temp.dsn)
      url.username = login
      url.password = password
      clients[id] = new Client({ connectionString: url.toString() })
      await clients[id].connect()
    }
  }, 60_000)

  afterAll(async () => {
    await Promise.all(Object.values(clients).map((client) => client.end()))
    for (const login of logins) {
      await temp.db.query(`DROP OWNED BY ${login}`)
      await temp.db.query(`DROP ROLE ${login}`)
    }
    await temp.drop()
  })

  /** Whether the statement touched a row; always rolled back. */
  async function allowed(letter: Letter, sql: string): Promise<boolean> {
    const client = clients[letter]
    await client.query('BEGIN')
    try {
      return ((await client.query(sql)).rowCount ?? 0) > 0
    } catch (error) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only reads the optional code pg puts on its errors.
      if ((error as { code?: string }).code !== '42501') {
        throw new Error(`${letter}: ${sql}`, { cause: error })
      }
      return false
    } finally {
      await client.query('ROLLBACK')
    }
  }

  async function who(sql: (me: Letter) => string): Promise<string> {
    let letters = ''
    for (const letter of LETTERS) {
      letters += (await allowed(letter, sql(letter))) ? letter : ''
    }
    return letters
  }

  it('lets exactly the matrix roles write', async () => {
    const actual: Record<string, string> = {}
    const expected: Record<string, string> = {}
    for (const [name, [letters, sql]] of Object.entries(WRITES)) {
      actual[name] = await who(sql)
      expected[name] = letters
    }
    for (const [table, sql] of Object.entries(ENGINE_ONLY)) {
      actual[table] = await who(() => sql)
      expected[table] = ''
    }
    expect(actual).toEqual(expected)
  })

  it('lets exactly the matrix roles read, on every table', async () => {
    const tables = await temp.db.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables
       WHERE table_schema = current_schema() ORDER BY 1`
    )
    const actual: Record<string, string> = {}
    for (const { name } of tables) {
      actual[name] = await who(() => `SELECT 1 FROM ${name}`)
    }
    expect(actual).toEqual(READS)
  })

  it('shows a runner the rows of its own tickets only', async () => {
    const tables = await temp.db.query<{ name: string; ticket: string }>(
      `SELECT table_name AS name, column_name AS ticket FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND (column_name = 'ticket_id' OR (table_name = 'tickets' AND column_name = 'id'))`
    )
    const foreign: string[] = []
    for (const { name, ticket } of tables) {
      if (await allowed('R', `SELECT 1 FROM ${name} WHERE ${ticket} IN ('t2', 't3')`)) {
        foreign.push(name)
      }
    }
    expect(foreign.sort()).toEqual([])
  })

  it('shows a runner the full budgets of its own tickets only', async () => {
    const full = (ticket: string) => () =>
      `SELECT * FROM quibo_full_cloud_budgets('${ticket}', 'm-R')`
    expect(await allowed('R', full('t1')())).toBe(true)
    expect(await allowed('R', full('t2')())).toBe(false)
  })
})
