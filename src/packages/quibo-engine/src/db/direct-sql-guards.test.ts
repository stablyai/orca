import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type Database, type EngineContext } from '../contracts'
import { createEventStore, createMemberService } from '../tickets'
import { createDatabase } from '.'
import { createTemporaryDatabase, type TemporaryDatabase } from './__fixtures__/temporary-database'

const REFUSED = { code: '42501' }
const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('direct SQL with a member login', () => {
  let temp: TemporaryDatabase
  const opened: Database[] = []
  const logins: string[] = []
  const members: Record<string, Database> = {}

  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: logins need only these
    const context = {
      db: temp.db,
      // ast-grep-ignore: test-no-wall-clock -- leases are also judged by the database clock
      clock: { now: () => new Date() }
    } as EngineContext
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    await temp.db.query(
      `INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner'),
       ('member', 'M', 'member'), ('admin', 'A', 'admin'), ('runner', 'R', 'cloud-runner')`
    )
    for (const id of ['member', 'admin', 'runner']) {
      const { login, password } = await context.members.createLogin(owner, id)
      logins.push(login)
      const url = new URL(temp.dsn)
      url.username = login
      url.password = password
      members[id] = createDatabase({ config: { dsn: url.toString() } })
      opened.push(members[id])
    }
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(
      `INSERT INTO tickets (id, number, project_id, title) VALUES
       ('mine', 1, 'p', 'Mine'), ('hidden', 2, 'p', 'Hidden')`
    )
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('rm', 'runner', 'R', 'cloud', true), ('mm', 'member', 'M', 'computer', true)`
    )
    await temp.db.query(
      `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
       VALUES ('mine', 'rm', 'lease', 1, now() + interval '5 minutes')`
    )
    await temp.db.query(
      `INSERT INTO approvals (id, ticket_id, step, decision, decided_by, decided_by_kind)
       VALUES ('done', 'mine', 'plan', 'rejected', 'owner', 'person'),
              ('open', 'mine', 'review', 'pending', NULL, NULL)`
    )
    await temp.db.query(
      `INSERT INTO approvals (id, ticket_id, step, approver) VALUES ('gate', 'mine', 'merge', 'owner')`
    )
  })

  afterAll(async () => {
    await Promise.all(opened.map((db) => db.close()))
    for (const login of logins) {
      await temp.db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${login}`)
      await temp.db.query(`DROP OWNED BY ${login}`)
      await temp.db.query(`DROP ROLE ${login}`)
    }
    await temp.drop()
  })

  it('never stores a message from a login without its author', async () => {
    const unsigned = `INSERT INTO messages (id, ticket_id, body) VALUES ($1, 'mine', 'x')
      RETURNING author_id`
    expect(await members.member.query(unsigned, ['unsigned-member'])).toEqual([
      { author_id: 'member' }
    ])
    expect(await members.runner.query(unsigned, ['unsigned-runner'])).toEqual([
      { author_id: 'runner' }
    ])
  })

  it('keeps the database closed to roles that are not member logins', async () => {
    const outsider = `quibo_outsider_${temp.dsn.slice(-12)}`
    await temp.db.query(`CREATE ROLE ${outsider} LOGIN PASSWORD 'synthetic'`)
    const url = new URL(temp.dsn)
    url.username = outsider
    url.password = 'synthetic'
    const db = createDatabase({ config: { dsn: url.toString() } })
    try {
      await expect(db.query('SELECT 1')).rejects.toMatchObject(REFUSED)
      await expect(members.member.query('CREATE TEMP TABLE t (i int)')).rejects.toMatchObject(
        REFUSED
      )
    } finally {
      await db.close()
      await temp.db.query(`DROP ROLE ${outsider}`)
    }
  })

  it('lets a runner renew its claim and nothing else', async () => {
    const runner = members.runner!
    for (const change of [
      `ticket_id = 'hidden'`,
      `expires_at = now() + interval '1 year'`,
      `claim_number = 9`,
      `lease_id = 'other'`
    ]) {
      await expect(runner.query(`UPDATE claims SET ${change}`)).rejects.toMatchObject(REFUSED)
    }
    expect(await runner.query('SELECT id FROM tickets')).toEqual([{ id: 'mine' }])
    await runner.query(`UPDATE claims SET expires_at = now() + interval '10 minutes'`)
    await temp.db.query(`UPDATE claims SET expires_at = now() - interval '1 second'`)
    // An expired claim is out of the runner's sight or refused; either way it stays expired.
    await runner
      .query(`UPDATE claims SET expires_at = now() + interval '5 minutes'`)
      .catch(() => undefined)
    expect(await temp.db.query('SELECT expires_at < now() AS expired FROM claims')).toEqual([
      { expired: true }
    ])
  })

  it('keeps a decided approval decided and a pending one on its step', async () => {
    const member = members.member!
    const decide = `decision = 'approved', decided_by = 'member', decided_by_kind = 'person'`
    await expect(
      member.query(`UPDATE approvals SET ${decide} WHERE id = 'done'`)
    ).rejects.toMatchObject(REFUSED)
    await expect(
      member.query(`UPDATE approvals SET ${decide}, ticket_id = 'hidden' WHERE id = 'open'`)
    ).rejects.toMatchObject(REFUSED)
    await member.query(`UPDATE approvals SET ${decide} WHERE id = 'open'`)
  })

  it('lets no member or admin login decide for the owner or drop that rule', async () => {
    for (const id of ['member', 'admin']) {
      const decide = `decision = 'approved', decided_by = '${id}', decided_by_kind = 'person'`
      for (const change of [decide, `${decide}, approver = NULL`, 'approver = NULL']) {
        await expect(
          members[id].query(`UPDATE approvals SET ${change} WHERE id = 'gate'`)
        ).rejects.toMatchObject(REFUSED)
      }
    }
  })

  it('refuses spend that would poison a budget', async () => {
    for (const amount of ['NaN', 'Infinity']) {
      await expect(
        members.member!.query(
          `INSERT INTO spend (ticket_id, machine_id, amount) VALUES ('mine', 'mm', '${amount}')`
        )
      ).rejects.toMatchObject({ code: '23514' })
    }
  })
})
