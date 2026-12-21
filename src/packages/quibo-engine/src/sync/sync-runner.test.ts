import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cloudBudgetRefusal } from '../budget'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { linkLocalDatabase, syncDatabases } from '.'
import { OUTRUN_REASON } from './dropped-result'

describe.skipIf(!process.env[TEST_DSN_ENV])('what a cloud runner can push', () => {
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
    await central.query(`INSERT INTO members (id, name, role) VALUES ('r', 'R', 'cloud-runner')`)
    await central.query(
      `INSERT INTO projects (id, name, folder) VALUES ('p', 'p', '/tmp/p'), ('p2', 'p2', '/tmp/p2')`
    )
    await central.query(`INSERT INTO tickets (id, project_id, title) VALUES ('t', 'p', 'T')`)
    // Pull follows the history: a ticket without events never reaches the local copy.
    await central.query(`INSERT INTO events (id, ticket_id, author, type, data)
      VALUES ('e', 't', '{"type":"system","name":"engine"}', 'ticket.created', '{}')`)
    await central.query(`INSERT INTO machines (id, owner_id, name, kind, run_agents)
      VALUES ('box', 'r', 'box', 'cloud', true)`)
    await central.query(`INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
      VALUES ('t', 'box', 'l', 1, now() + interval '1 hour')`)
    const [created] = await central.query<{ login: string }>(
      `SELECT quibo_create_login('r', 'synthetic') AS login`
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

  const stateOf = (db: TemporaryDatabase['db']) =>
    db.query(`SELECT title, status, project_id AS project,
      ARRAY(SELECT id FROM messages ORDER BY id) AS messages FROM tickets`)

  it('delivers work on the claimed ticket', async () => {
    await local.query(`INSERT INTO messages (id, ticket_id, body) VALUES ('m', 't', 'ok')`)
    await local.query(`UPDATE tickets SET status = 'running'`)

    expect((await sync()).conflicts).toEqual([])
    expect(await stateOf(central)).toEqual([
      { title: 'T', status: 'running', project: 'p', messages: ['m'] }
    ])
  })

  it('converges on central after losing the claim', async () => {
    await central.query(`DELETE FROM claims`)
    await local.query(`INSERT INTO messages (id, ticket_id, body) VALUES ('m', 't', 'late')`)
    await local.query(`UPDATE tickets SET status = 'done'`)
    await local.query(`UPDATE tickets SET status = 'cancelled', title = 'late'`)

    expect((await sync()).conflicts).toHaveLength(3)
    const untouched = [{ title: 'T', status: 'open', project: 'p', messages: [] }]
    expect(await stateOf(central)).toEqual(untouched)
    expect(await stateOf(local)).toEqual(untouched)
    expect(await local.query('SELECT 1 FROM outbox')).toEqual([])
  })

  it('cannot widen its own reach', async () => {
    for (const sql of [
      `UPDATE tickets SET project_id = 'p2'`,
      `UPDATE tickets SET claim_number = 99`,
      `INSERT INTO events (id, ticket_id, author, type, data)
        VALUES ('f', NULL, '{"memberId":"other"}', 'ticket.conflict', '{}')`,
      `INSERT INTO events (id, ticket_id, author, type, data)
        VALUES ('f', NULL, '{"memberId":"r"}', 'ticket.created', '{}')`
    ]) {
      await expect(member.query(sql)).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('flags the ticket when another machine took it over before its result arrived', async () => {
    const claimed = (machine: string, number: number) =>
      central.query(
        `INSERT INTO events (id, ticket_id, author, type, data)
         VALUES ($1, 't', '{"type":"system","name":"engine"}', 'claim.claimed', $2)`,
        [`claimed-${number}`, JSON.stringify({ machineId: machine, claimNumber: number })]
      )
    await claimed('box', 1)
    await central.query(`UPDATE tickets SET claim_number = 1, status = 'running'`)
    await sync()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tickets read only these
    const context = { db: local, clock: { now: () => new Date() } } as EngineContext
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    const run: Actor = { kind: 'engine', memberId: 'r', machineId: 'box', role: 'owner' }
    const { version } = await context.tickets.get(run, 't')
    await context.tickets.update(run, 't', version, { status: 'done', reason: '' })

    await central.query(`INSERT INTO members (id, name, role) VALUES ('o', 'O', 'owner')`)
    await central.query(`INSERT INTO machines (id, owner_id, name, kind, run_agents)
      VALUES ('other', 'o', 'other', 'computer', true)`)
    await claimed('other', 2)
    await central.query(`DELETE FROM claims`)
    await central.query(`UPDATE tickets SET claim_number = 2, status = 'done'`)
    await sync()

    expect(await central.query(`SELECT status, reason FROM tickets`)).toEqual([
      { status: 'needs-owner', reason: OUTRUN_REASON }
    ])
    expect(
      await central.query(
        `SELECT data FROM events WHERE ticket_id = 't' AND type = 'ticket.conflict'`
      )
    ).toEqual([
      {
        data: {
          field: 'status',
          kept: 'done',
          rejected: 'done',
          claimLost: true,
          claimNumber: 2,
          lostClaimNumber: 1
        }
      }
    ])
  })

  it('counts run spend once on central, whether or not the claim survived', async () => {
    const spend = (uid: string, amount: number) =>
      local.query(
        `INSERT INTO spend (uid, ticket_id, machine_id, amount) VALUES ($1, 't', 'box', $2)`,
        [uid, amount]
      )
    await spend('during', 2)
    await local.query(`INSERT INTO events (id, ticket_id, author, type, data)
      VALUES ('s1', 't', '{"memberId":"r"}', 'spend.recorded', '{"machineId":"box","amount":2}')`)
    expect((await sync()).conflicts).toEqual([])

    await central.query(
      `INSERT INTO events (id, ticket_id, author, type, data)
      VALUES ('c', 't', '{"type":"system","name":"engine"}', 'claim.claimed', '{"machineId":"box"}')`
    )
    await central.query(`DELETE FROM claims`)
    await spend('after', 3)
    await local.query(`INSERT INTO events (id, ticket_id, author, type, data)
      VALUES ('s2', 't', '{"memberId":"r"}', 'spend.recorded', '{"machineId":"box","amount":3}')`)
    expect((await sync()).conflicts).toEqual([])
    await sync()

    const total = `SELECT sum(amount)::float AS total FROM spend`
    expect(await central.query(total)).toEqual([{ total: 5 }])
    expect(await local.query(total)).toEqual([{ total: 5 }])
    expect(
      await central.query(`SELECT id FROM events WHERE type = 'spend.recorded' ORDER BY id`)
    ).toEqual([{ id: 's1' }, { id: 's2' }])
  })

  it('holds a cloud runner to a budget it cannot read', async () => {
    await central.query(`INSERT INTO budgets (scope_kind, tiers, limit_amount)
      VALUES ('global', '[]', 1)`)
    await central.query(`INSERT INTO spend (ticket_id, machine_id, amount) VALUES ('t', 'box', 2)`)

    expect(await cloudBudgetRefusal(member, 't', 'box')).toBe(
      'The overall budget is used up: 2 spent of 1'
    )
  })
})
