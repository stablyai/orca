import { createClaimService } from '../claims'
import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext, type Role } from '../contracts'
import { createAuthenticator } from '../machines'
import { createCentralClaimService, linkLocalDatabase, syncDatabases } from '../sync'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createDatabase } from '.'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from './__fixtures__/temporary-database'

const REFUSED = { code: '42501' }
const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const actor = (memberId: string, role: Role): Actor => ({ ...owner, memberId, role })

function services(dsn: string): EngineContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tickets and members read only these
  const context = {
    db: createDatabase({ config: { dsn } }),
    // ast-grep-ignore: test-no-wall-clock -- lease expiry is also judged by the database clock
    clock: { now: () => new Date() }
  } as EngineContext
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  context.tickets = createTicketService(context)
  return context
}

async function run(dsn: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: dsn })
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

describe.skipIf(!process.env[TEST_DSN_ENV])('database logins for members', () => {
  const temps: TemporaryDatabase[] = []
  const opened: EngineContext[] = []
  const logins: string[] = []
  const orgOwner = `quibo_orgowner_${randomBytes(6).toString('hex')}`
  const dsns: Record<string, string> = {}
  let central: EngineContext
  let admin: TemporaryDatabase
  let ticketId: string
  let hiddenId: string

  function as(dsn: string, user: string, password: string): string {
    const url = new URL(dsn)
    url.username = user
    url.password = password
    return url.toString()
  }
  function open(dsn: string): EngineContext {
    const context = services(dsn)
    opened.push(context)
    return context
  }
  const by = (name: string) => open(dsns[name]!)

  beforeAll(async () => {
    admin = await createTemporaryDatabase()
    temps.push(admin)
    await admin.db.query(`CREATE ROLE ${orgOwner} LOGIN CREATEROLE PASSWORD 'synthetic-owner'`)
    const name = new URL(admin.dsn).pathname.slice(1)
    await admin.db.query(`ALTER DATABASE ${name} OWNER TO ${orgOwner}`)
    central = open(as(admin.dsn, orgOwner, 'synthetic-owner'))
    await central.db.migrate()
    await startNewTickets(central.db)
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    for (const [id, role] of [
      ['boss', 'owner'],
      ['admin', 'admin'],
      ['member', 'member'],
      ['viewer', 'viewer'],
      ['runner', 'cloud-runner'],
      ['leaver', 'member']
    ] as const) {
      await central.db.query('INSERT INTO members (id, name, role) VALUES ($1, $1, $2)', [id, role])
    }
    for (const id of ['boss', 'admin', 'member', 'viewer', 'runner', 'leaver']) {
      const { login, password } = await central.members.createLogin(owner, id)
      logins.push(login)
      dsns[id] = as(admin.dsn, login, password)
    }
    await central.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    ticketId = (await central.tickets.create(owner, { projectId: 'p', title: 'T' })).id
    hiddenId = (await central.tickets.create(owner, { projectId: 'p', title: 'Hidden' })).id
    await central.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('rm', 'runner', 'R', 'cloud', true), ('om', 'owner', 'O', 'computer', false)`
    )
    await central.db.query(
      `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
       VALUES ($1, 'rm', 'lease', 1, now() + interval '1 hour')`,
      [ticketId]
    )
  })

  afterAll(async () => {
    await Promise.all(opened.map((context) => context.db.close()))
    for (const temp of temps) {
      await temp.drop()
    }
    const url = process.env[TEST_DSN_ENV]!
    for (const role of [...logins, orgOwner]) {
      await run(url, `DROP ROLE IF EXISTS ${role}`)
    }
  })

  const comment = `INSERT INTO messages (id, ticket_id, author_id, body)
    VALUES (gen_random_uuid()::text, $1, $2, 'hi')`

  it('lets a viewer read and refuses every write', async () => {
    const viewer = by('viewer')
    expect((await viewer.db.query('SELECT id FROM tickets')).length).toBe(2)
    await expect(viewer.db.query(comment, [ticketId, 'viewer'])).rejects.toMatchObject(REFUSED)
    await expect(
      viewer.tickets.create(actor('viewer', 'owner'), { projectId: 'p', title: 'no' })
    ).rejects.toMatchObject(REFUSED)
    expect(await viewer.db.query(`UPDATE tickets SET title = 'x' RETURNING id`)).toEqual([])
    expect(await viewer.db.query('DELETE FROM claims RETURNING ticket_id')).toEqual([])
    await expect(viewer.members.add(actor('viewer', 'owner'), 'x', 'viewer')).rejects.toMatchObject(
      { code: 'forbidden' }
    )
  })

  it('is not fooled by a temporary table standing in for the login map', async () => {
    // Logins have no TEMP by default; an operator may grant it back.
    const database = new URL(admin.dsn).pathname.slice(1)
    await admin.db.query(`GRANT TEMPORARY ON DATABASE ${database} TO PUBLIC`)
    const viewer = by('viewer')
    const spoofed = viewer.db.transaction(async (tx) => {
      await tx.query(
        `CREATE TEMP TABLE member_logins AS SELECT session_user::text AS login, 'owner'::text AS member_id`
      )
      await tx.query(comment, [ticketId, 'viewer'])
    })
    await expect(spoofed).rejects.toMatchObject(REFUSED)
  })

  it('lets a member work on tickets but not manage anything', async () => {
    const member = by('member')
    await member.tickets.create(actor('member', 'member'), { projectId: 'p', title: 'mine' })
    await member.db.query(comment, [ticketId, 'member'])
    await expect(member.db.query(comment, [ticketId, 'owner'])).rejects.toMatchObject(REFUSED)
    for (const sql of [
      `INSERT INTO members (id, name, role) VALUES ('x', 'x', 'viewer')`,
      `INSERT INTO projects (id, name) VALUES ('x', 'x')`,
      `INSERT INTO workflows DEFAULT VALUES`,
      `INSERT INTO budgets DEFAULT VALUES`,
      `SELECT quibo_create_login('owner', 'synthetic')`,
      `SELECT quibo_revoke_login('viewer')`,
      `UPDATE member_logins SET member_id = 'owner'`,
      `UPDATE events SET type = 'x'`
    ]) {
      await expect(member.db.query(sql), sql).rejects.toMatchObject(REFUSED)
    }
    expect(await member.db.query(`UPDATE members SET role = 'owner' RETURNING id`)).toEqual([])
  })

  it('lets an admin manage everyone except owners', async () => {
    const admins = by('admin')
    const me = actor('admin', 'admin')
    const added = await admins.members.add(me, 'new', 'viewer')
    await admins.members.setRole(me, added.id, 'member')
    await admins.members.remove(me, added.id)
    // Claiming to be an owner to the engine changes nothing for the database.
    const forged = actor('admin', 'owner')
    await expect(admins.members.add(forged, 'x', 'owner')).rejects.toMatchObject({
      code: 'forbidden'
    })
    await expect(admins.members.setRole(forged, 'admin', 'owner')).rejects.toMatchObject({
      code: 'forbidden'
    })
    await expect(admins.members.remove(forged, 'boss')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(admins.members.createLogin(forged, 'boss')).rejects.toMatchObject({
      code: 'forbidden'
    })
    expect(
      await admins.db.query(`UPDATE members SET role = 'viewer' WHERE role = 'owner' RETURNING id`)
    ).toEqual([])
  })

  it('never replaces a login password without an explicit reset', async () => {
    const before = dsns.member!
    await expect(central.members.createLogin(owner, 'member')).rejects.toMatchObject({
      code: 'invalid'
    })
    await expect(
      by('admin').db.query(`SELECT quibo_create_login('member', 'synthetic')`)
    ).rejects.toMatchObject({ code: '23505' })
    await run(before, 'SELECT 1')
    const reset = await central.members.createLogin(owner, 'member', { reset: true })
    logins.push(reset.login)
    dsns.member = as(admin.dsn, reset.login, reset.password)
    await run(dsns.member, 'SELECT 1')
    await expect(run(before, 'SELECT 1')).rejects.toThrow()
  })

  it('never leaves the organization without an owner', async () => {
    const boss = by('boss')
    await boss.members.setRole(actor('boss', 'owner'), 'owner', 'admin')
    await expect(
      boss.members.setRole(actor('boss', 'owner'), 'boss', 'member')
    ).rejects.toMatchObject({ code: 'invalid' })
    await expect(
      boss.db.query(`UPDATE members SET role = 'member' WHERE id = 'boss'`)
    ).rejects.toMatchObject({ code: '23514' })
    await boss.members.setRole(actor('boss', 'owner'), 'owner', 'owner')
  })

  it('shows a cloud runner only the ticket it holds', async () => {
    const runner = by('runner')
    expect(await runner.db.query('SELECT id FROM tickets')).toEqual([{ id: ticketId }])
    expect(await runner.db.query('SELECT id FROM members')).toEqual([{ id: 'runner' }])
    await runner.db.query(comment, [ticketId, 'runner'])
    await expect(runner.db.query(comment, [hiddenId, 'runner'])).rejects.toMatchObject(REFUSED)
    await expect(
      runner.db
        .query(`INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
        VALUES ('${hiddenId}', 'rm', 'other', 1, now() + interval '1 hour')`)
    ).rejects.toMatchObject(REFUSED)
  })

  it('refuses taking over a live claim from another machine', async () => {
    const member = by('member')
    await member.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('mm', 'member', 'M', 'computer', true)`
    )
    await expect(
      member.db.query(`UPDATE claims SET machine_id = 'mm' WHERE ticket_id = $1`, [ticketId])
    ).rejects.toMatchObject(REFUSED)
  })

  it('refuses an event a member did not sign', async () => {
    const add = `INSERT INTO events (id, ticket_id, author, type, data)
      VALUES (gen_random_uuid()::text, $1, $2, 'ticket.note', '{}')`
    const member = by('member')
    for (const unsigned of [{ kind: 'person' }, { kind: 'engine', memberId: null }]) {
      await expect(member.db.query(add, [ticketId, unsigned])).rejects.toMatchObject(REFUSED)
    }
    await member.db.query(add, [ticketId, actor('member', 'member')])
  })

  it('records an approval only for a person, whoever writes it', async () => {
    const violated = { code: '23514' }
    await central.db.query(
      `INSERT INTO approvals (id, ticket_id, step, requested_at) VALUES ('ap', $1, 'ship', now())`,
      [ticketId]
    )
    const decide = `UPDATE approvals SET decision = 'approved', decided_by = 'member',
      decided_at = now()`
    const report = `INSERT INTO events (id, ticket_id, author, type, data)
      VALUES (gen_random_uuid()::text, $1, $2, 'approval.decided', '{}')`
    const agent = { ...actor('member', 'member'), kind: 'agent' }
    for (const db of [by('member').db, central.db]) {
      await expect(db.query(decide)).rejects.toMatchObject(violated)
      await expect(db.query(`${decide}, decided_by_kind = 'agent'`)).rejects.toMatchObject(violated)
      await expect(db.query(report, [ticketId, agent])).rejects.toMatchObject(violated)
    }
    await by('member').db.query(`${decide}, decided_by_kind = 'person'`)
  })

  it('syncs a teammate computer using only their own login', async () => {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    await temp.db.migrate()
    const local = open(temp.dsn)
    const remote = by('member')
    await linkLocalDatabase(local.db, remote.db)
    await syncDatabases(local.db, remote.db)
    const made = await local.tickets.create(actor('member', 'member'), {
      projectId: 'p',
      title: 'from a laptop'
    })
    expect((await syncDatabases(local.db, remote.db)).conflicts).toEqual([])
    expect(await central.db.query('SELECT id FROM tickets WHERE id = $1', [made.id])).toHaveLength(
      1
    )

    await local.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('laptop', 'member', 'Laptop', 'computer', true)`
    )
    const me = actor('member', 'member')
    const claims = createCentralClaimService(local, remote.db)
    const held = (await claims.claim(me, made.id, 'laptop'))!
    expect(held).toMatchObject({ machineId: 'laptop' })
    await claims.heartbeat(me, held)
    await claims.release(me, held)
    // The engine's own writes carry no member until they reach central.
    const engine: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'member' }
    await claims.release(engine, (await claims.claim(engine, made.id, 'laptop'))!)
    await local.db.transaction((tx) =>
      local.events.append(tx, { ticketId: made.id, author: engine, type: 'ticket.note', data: {} })
    )
    expect((await syncDatabases(local.db, remote.db)).conflicts).toEqual([])
    expect(
      await central.db.query(
        `SELECT 1 FROM events WHERE ticket_id = $1 AND type = 'ticket.note'
         AND author->>'memberId' = 'member'`,
        [made.id]
      )
    ).toHaveLength(1)
  })

  it('gives a login nothing in another organization on the same server', async () => {
    const other = await createTemporaryDatabase()
    temps.push(other)
    await other.db.migrate()
    const url = new URL(dsns.member!)
    url.pathname = new URL(other.dsn).pathname
    await expect(open(url.toString()).db.query('SELECT * FROM members')).rejects.toMatchObject(
      REFUSED
    )
  })

  it('keeps runner rules to owners and admins even in direct SQL', async () => {
    const member = by('member').db
    const rule = `INSERT INTO ticket_overrides (ticket_id, runner, set_by) VALUES ($1, '{}', $2)`
    const allow = `INSERT INTO machine_allowances (ticket_id, machine_id, allowed_by)
                   VALUES ($1, $2, $3)`
    await expect(member.query(rule, [ticketId, 'member'])).rejects.toMatchObject(REFUSED)
    await expect(member.query(allow, [ticketId, 'om', 'member'])).rejects.toMatchObject(REFUSED)

    const manager = by('admin').db
    await manager.query(rule, [ticketId, 'admin'])
    await manager.query(allow, [ticketId, 'om', 'admin'])
    expect(await member.query('DELETE FROM ticket_overrides RETURNING 1 AS x')).toEqual([])
    expect(await member.query('DELETE FROM machine_allowances RETURNING 1 AS x')).toEqual([])
    await expect(
      member.query(`UPDATE machine_allowances SET machine_id = 'rm', used_at = now()`)
    ).rejects.toMatchObject(REFUSED)

    const spend = 'UPDATE machine_allowances SET used_at = now() RETURNING machine_id'
    expect(await member.query(spend)).toEqual([{ machine_id: 'om' }])
    // A spent allowance stays spent.
    expect(await member.query('UPDATE machine_allowances SET used_at = NULL RETURNING 1')).toEqual(
      []
    )
    await manager.query('UPDATE machine_allowances SET used_at = NULL')
  })

  it('stops an admin deleting an owner machine or restoring a removed member', async () => {
    await central.db.query(
      `INSERT INTO members (id, name, role, removed_at) VALUES ('gone', 'G', 'member', now())`
    )
    await central.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('bm', 'boss', 'B', 'computer', false)`
    )
    const manager = by('admin').db
    expect(await manager.query(`DELETE FROM machines WHERE id = 'bm' RETURNING id`)).toEqual([])
    await expect(
      manager.query(`UPDATE members SET removed_at = NULL WHERE id = 'gone'`)
    ).rejects.toMatchObject(REFUSED)
  })

  it('cuts off a removed member: login, open session and machine token', async () => {
    const leaver = by('leaver')
    await leaver.db.query('SELECT 1 FROM tickets')
    await central.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('lm', 'leaver', 'L', 'computer', false)`
    )
    await central.db.query(
      `INSERT INTO machine_tokens (machine_id, token_hash)
       VALUES ('lm', encode(sha256('synthetic-token'::bytea), 'hex'))`
    )
    const authenticator = createAuthenticator(central)
    expect(await authenticator.authenticate('synthetic-token')).toMatchObject({
      memberId: 'leaver'
    })
    await central.members.remove(owner, 'leaver')
    await expect(leaver.db.query('SELECT 1 FROM tickets')).rejects.toThrow('refused the login')
    await expect(by('leaver').db.query('SELECT 1')).rejects.toThrow()
    expect(await authenticator.authenticate('synthetic-token')).toBeNull()
    expect((await central.members.list(owner)).map((m) => m.id)).not.toContain('leaver')
  })

  it('lets a cloud runner take back its own lapsed claim, but not someone else its', async () => {
    const context = by('runner')
    context.claims = createClaimService(context)
    const runner: Actor = { ...actor('runner', 'cloud-runner'), machineId: 'rm' }
    const ref = { ticketId, leaseId: 'lease', claimNumber: 1 }
    await central.db.query(
      `UPDATE tickets SET claim_number = 1, status = 'running' WHERE id = $1`,
      [ticketId]
    )
    const lapse = () => central.db.query(`UPDATE claims SET expires_at = now() - interval '1 hour'`)
    const live = () => central.db.query('SELECT lease_id FROM claims WHERE expires_at > now()')

    await lapse()
    await context.claims.renew(runner, ref)
    expect(await live()).toEqual([{ lease_id: 'lease' }])

    await lapse()
    central.claims = createClaimService(central)
    await central.claims.release({ ...owner, kind: 'engine', memberId: null }, ref)
    await central.db.query(`UPDATE tickets SET status = 'open' WHERE id = $1`, [ticketId])
    await expect(context.claims.renew(runner, { ...ref, leaseId: 'forged' })).rejects.toMatchObject(
      { code: 'claim-lost' }
    )
    await context.claims.renew(runner, ref)
    expect(await live()).toEqual([{ lease_id: 'lease' }])
    expect(await central.db.query(`SELECT status FROM tickets WHERE id = $1`, [ticketId])).toEqual([
      { status: 'running' }
    ])
  })
})
