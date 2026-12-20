import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Role } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { linkLocalDatabase, syncDatabases } from '.'

describe.skipIf(!process.env[TEST_DSN_ENV])('sync after a role was lowered while offline', () => {
  const temps: TemporaryDatabase[] = []
  let central: TemporaryDatabase['db']
  let local: TemporaryDatabase['db']
  let member: TemporaryDatabase['db']
  let login: string

  async function database(): Promise<TemporaryDatabase> {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    await temp.db.migrate()
    return temp
  }
  const sync = () => syncDatabases(local, member)

  beforeEach(async () => {
    const [centralTemp, localTemp] = [await database(), await database()]
    central = centralTemp.db
    local = localTemp.db
    await central.query(`INSERT INTO members (id, name, role) VALUES ('dana', 'D', 'admin')`)
    await central.query(`INSERT INTO projects (id, name, folder) VALUES ('p', 'p', '/tmp/p')`)
    await central.query(`INSERT INTO tickets (id, project_id, title) VALUES ('t', 'p', 'T')`)
    // Pull follows the history: a ticket without events never reaches the local copy.
    await central.query(`INSERT INTO events (id, ticket_id, author, type, data)
      VALUES ('e', 't', '{"type":"system","name":"engine"}', 'ticket.created', '{}')`)
    await central.query(
      `INSERT INTO budgets (scope_kind, tiers, limit_amount) VALUES ('global', '[]', 10)`
    )
    await central.query(
      `INSERT INTO approvals (id, ticket_id, step, requested_at) VALUES ('a', 't', 's', now())`
    )
    const [created] = await central.query<{ login: string }>(
      `SELECT quibo_create_login('dana', 'synthetic') AS login`
    )
    login = created.login
    const dsn = new URL(centralTemp.dsn)
    dsn.username = login
    dsn.password = 'synthetic'
    member = createDatabase({ config: { dsn: dsn.toString() } })
    await linkLocalDatabase(local, member)
    await sync()
  })

  afterEach(async () => {
    await member.close()
    await central.query(`DROP OWNED BY ${login}`)
    await central.query(`DROP ROLE ${login}`)
    for (const temp of temps.splice(0)) {
      await temp.drop()
    }
  })

  async function workOffline(): Promise<void> {
    await local.query(`INSERT INTO goals (id, title, metric, target, budget, deadline, created_at)
      VALUES ('g', 'G', 'm', 1, 1, now(), now())`)
    await local.query(`UPDATE budgets SET limit_amount = 99`)
    await local.query(`INSERT INTO doctor_settings (max_concurrent, max_per_window, window_minutes)
      VALUES (9, 9, 60)`)
    await local.query(
      `UPDATE approvals SET decision = 'approved', decided_by = 'dana',
        decided_by_kind = 'person', decided_at = now()`
    )
  }

  const stateOf = (db: TemporaryDatabase['db']) =>
    db.query(`SELECT (SELECT limit_amount::int FROM budgets) AS budget,
      (SELECT count(*)::int FROM doctor_settings) AS caps,
      (SELECT count(*)::int FROM goals) AS goals,
      (SELECT decision FROM approvals) AS decision`)
  const onCentral = () => stateOf(central)
  const lower = (role: Role) => central.query(`UPDATE members SET role = $1`, [role])

  it.each([
    ['member', ['goals', 'budget', 'doctor_settings'], 'approved'],
    ['viewer', ['goals', 'budgets', 'doctor_settings', 'approvals'], 'pending']
  ] as const)(
    'refuses, on the record, what a new %s may not do',
    async (role, refused, decision) => {
      await lower(role)
      await workOffline()

      expect((await sync()).conflicts.map(({ field }) => field)).toEqual(refused)

      expect(await onCentral()).toEqual([{ budget: 10, caps: 0, goals: 0, decision }])
      expect(await stateOf(local)).toEqual(await onCentral())
      expect(await local.query('SELECT 1 FROM outbox')).toEqual([])
      const logged = `SELECT data->>'field' AS field FROM events
      WHERE type LIKE '%.conflict' AND author->>'memberId' = 'dana'`
      expect((await central.query(logged)).map((row) => Object(row).field).sort()).toEqual(
        [...refused].sort()
      )
    }
  )

  it('removes what a refused change added from the local copy', async () => {
    await lower('viewer')
    await local.transaction(async (tx) => {
      await tx.query(`INSERT INTO tickets (id, project_id, title) VALUES ('n', 'p', 'N')`)
      await tx.query(`INSERT INTO events (id, ticket_id, author, type, data)
        VALUES ('en', 'n', '{"type":"system","name":"engine"}', 'ticket.created', '{}')`)
    })
    // A later change that hangs off the refused ticket.
    await local.query(`INSERT INTO messages (id, ticket_id, body)
      VALUES ('m', 'n', 'hi')`)

    await sync()

    const rows = `SELECT ARRAY(SELECT id FROM tickets) AS tickets,
      ARRAY(SELECT id FROM messages) AS messages,
      ARRAY(SELECT id FROM events WHERE id IN ('e', 'en')) AS events`
    expect(await local.query(rows)).toEqual([{ tickets: ['t'], messages: [], events: ['e'] }])
  })

  it('refuses later changes to a ticket central never took instead of wedging', async () => {
    await central.query(`INSERT INTO goals (id, title, metric, target, budget, deadline, created_at)
      VALUES ('cg', 'G', 'm', 1, 1, now(), now())`)
    await central.query(`INSERT INTO milestones (id, goal_id, title) VALUES ('ms', 'cg', 'M')`)
    await sync()
    // A member may file the ticket but not link it, so the whole change is refused.
    await lower('member')
    await local.transaction(async (tx) => {
      await tx.query(`INSERT INTO tickets (id, project_id, title) VALUES ('n', 'p', 'N')`)
      await tx.query(`INSERT INTO milestone_tickets (ticket_id, milestone_id) VALUES ('n', 'ms')`)
    })
    await local.query(`UPDATE tickets SET title = 'renamed' WHERE id = 'n'`)
    await local.query(`INSERT INTO messages (id, ticket_id, body) VALUES ('m', 'n', 'hi')`)

    await sync()

    expect(await local.query('SELECT 1 FROM outbox')).toEqual([])
    expect(await local.query(`SELECT id FROM tickets`)).toEqual([{ id: 't' }])
    expect(await local.query(`SELECT id FROM messages`)).toEqual([])
    expect(await central.query(`SELECT id FROM tickets`)).toEqual([{ id: 't' }])
  })
})
