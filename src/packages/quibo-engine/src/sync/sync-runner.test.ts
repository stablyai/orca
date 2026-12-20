import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { linkLocalDatabase, syncDatabases } from '.'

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
})
