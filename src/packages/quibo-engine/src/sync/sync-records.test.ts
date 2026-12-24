import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApprovalService } from '../approvals'
import { createBudgetService } from '../budget'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createDoctorSettings } from '../doctor/settings'
import { createMachineService } from '../machines'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { NO_FACTS, saveFacts } from '../tickets/ticket-facts'
import { linkLocalDatabase, syncDatabases } from '.'

const owner: Actor = { kind: 'person', memberId: 'boss', machineId: null, role: 'owner' }

function services(temp: TemporaryDatabase): EngineContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these services read only these
  const context = {
    db: temp.db,
    config: { options: {} },
    clock: { now: () => new Date('2026-01-01T00:00:00Z') }
  } as EngineContext
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  context.tickets = createTicketService(context)
  return context
}

describe.skipIf(!process.env[TEST_DSN_ENV])('sync of approvals, money, machines, doctor', () => {
  const temps: TemporaryDatabase[] = []
  let central: EngineContext
  let local: EngineContext
  let ticketId: string

  async function database(): Promise<EngineContext> {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    await temp.db.migrate()
    return services(temp)
  }
  const sync = () => syncDatabases(local.db, central.db)
  const rows = async (context: EngineContext, sql: string) => context.db.query(sql)
  const both = async (sql: string) => [await rows(central, sql), await rows(local, sql)]
  const limit = (context: EngineContext, amount: number) =>
    createBudgetService(context).set(owner, {
      scope: { kind: 'global', id: null },
      tiers: [],
      limit: amount
    })
  const cap = (context: EngineContext, maxConcurrent: number, actor = owner) =>
    createDoctorSettings(context).setLimits(actor, {
      maxConcurrent,
      maxPerWindow: 5,
      windowMinutes: 60
    })
  const caps = 'SELECT max_concurrent AS n FROM doctor_settings'
  const addMachine = (context: EngineContext, id: string) =>
    context.db.query(
      `INSERT INTO machines (id, owner_id, name, kind) VALUES ($1, 'boss', $1, 'computer')`,
      [id]
    )
  const ask = (context: EngineContext, id: string, step: string) =>
    context.db.query(
      `INSERT INTO approvals (id, ticket_id, step, requested_at) VALUES ($1, $2, $3, now())`,
      [id, ticketId, step]
    )

  beforeEach(async () => {
    central = await database()
    local = await database()
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('boss', 'B', 'owner')`)
    const project = await central.members.addProject(owner, {
      name: 'p',
      repo: null,
      folder: '/tmp/p'
    })
    ticketId = (await central.tickets.create(owner, { projectId: project.id, title: 'T' })).id
    await linkLocalDatabase(local.db, central.db)
    await sync()
  })
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((temp) => temp.drop()))
  })

  it('adds offline spend once, next to central spend', async () => {
    await addMachine(local, 'm')
    const spend = { ticketId, machineId: 'm', amount: 2 }
    await createBudgetService(local).record(owner, spend)
    await createBudgetService(local).record(owner, spend)
    await sync()
    await createBudgetService(central).record(owner, spend)
    const queued = await rows(local, 'SELECT * FROM outbox')
    expect(queued).toEqual([])

    await local.db.query('UPDATE sync_state SET position = 0')
    await sync()
    await sync()

    const total = 'SELECT count(*)::int AS n, sum(amount)::float AS total FROM spend'
    expect(await both(total)).toEqual([[{ n: 3, total: 6 }], [{ n: 3, total: 6 }]])
  })

  it('sends usage recorded offline to central and back to other computers once', async () => {
    await addMachine(local, 'm')
    await createBudgetService(local).record(owner, {
      ticketId,
      machineId: 'm',
      amount: 0,
      uid: '00000000-0000-4000-8000-000000000001',
      usage: {
        runner: 'orca',
        agent: 'claude',
        agentSessionId: null,
        claimNumber: 1,
        step: 'run',
        startedAt: null,
        endedAt: null,
        models: [{ model: null, tokens: null, costUsd: null, unknown: 'no-session' }]
      }
    })
    await sync()
    const other = await database()
    await linkLocalDatabase(other.db, central.db)
    await syncDatabases(other.db, central.db)
    await other.db.query('UPDATE sync_state SET position = 0')
    await syncDatabases(other.db, central.db)

    const usage = 'SELECT step, unknown, cost_usd FROM session_usage'
    const row = { step: 'run', unknown: 'no-session', cost_usd: null }
    expect([...(await both(usage)), await rows(other, usage)]).toEqual([[row], [row], [row]])
  })

  it('shares ticket facts, and the newest answer wins', async () => {
    const other = await database()
    await linkLocalDatabase(other.db, central.db)
    await syncDatabases(other.db, central.db)
    const { id } = await local.tickets.create(owner, {
      projectId: (await local.tickets.get(owner, ticketId)).projectId,
      title: 'From a card',
      sourceUrl: 'https://example.com/card'
    })
    await sync()
    await syncDatabases(other.db, central.db)
    const record = (context: EngineContext, day: number, ciState: 'failing' | 'passing') =>
      context.db.transaction(async (tx) => {
        const checkedAt = `2026-01-0${day}T00:00:00.000Z`
        const sourceUrl = 'https://example.com/card'
        await saveFacts(tx, id, { ...NO_FACTS, sourceUrl, prNumber: 7, ciState, checkedAt })
        const event = { ticketId: id, author: owner, type: 'pull-request.facts', data: {} }
        await context.events.append(tx, event)
      })
    await record(local, 1, 'failing')
    await record(other, 2, 'passing')
    await syncDatabases(other.db, central.db)
    await sync()
    await syncDatabases(other.db, central.db)

    for (const context of [central, local, other]) {
      const listed = (await context.tickets.list(owner)).find((ticket) => ticket.id === id)
      expect(listed?.facts).toEqual({
        ...NO_FACTS,
        sourceUrl: 'https://example.com/card',
        prNumber: 7,
        ciState: 'passing',
        checkedAt: '2026-01-02T00:00:00.000Z'
      })
    }
  })

  it('keeps the first decision of an approval', async () => {
    await ask(central, 'a', 'deploy')
    await sync()
    await createApprovalService(central).decide(owner, 'a', 'rejected')
    await createApprovalService(local).decide(owner, 'a', 'approved')

    expect((await sync()).conflicts).toEqual([
      { ticketId, field: 'approval', kept: 'rejected', rejected: 'approved' }
    ])
    expect(await both('SELECT decision FROM approvals')).toEqual([
      [{ decision: 'rejected' }],
      [{ decision: 'rejected' }]
    ])
    expect((await sync()).conflicts).toEqual([])
  })

  it('keeps one pending request when both sides asked for the same step', async () => {
    await ask(central, 'first', 'deploy')
    await ask(local, 'second', 'deploy')
    await sync()

    expect(await both('SELECT id FROM approvals')).toEqual([[{ id: 'first' }], [{ id: 'first' }]])
  })

  it('carries who may decide to central, also when a request gets stricter later', async () => {
    const rule = 'SELECT approver, claim_number AS claim FROM approvals'
    await ask(local, 'a', 'deploy')
    await sync()
    await local.db.query(`UPDATE approvals SET approver = 'owner', claim_number = 2`)
    await sync()
    const strict = [{ approver: 'owner', claim: 2 }]
    expect(await both(rule)).toEqual([strict, strict])

    await local.db.query(
      `INSERT INTO approvals (id, ticket_id, step, approver, claim_number)
       VALUES ('b', $1, 'merge', 'owner', 3)`,
      [ticketId]
    )
    await sync()
    expect(await rows(central, `${rule} WHERE id = 'b'`)).toEqual([{ approver: 'owner', claim: 3 }])
  })

  it('keeps the budget that reached central first', async () => {
    await limit(central, 10)
    await sync()
    await limit(central, 20)
    await limit(local, 30)

    expect((await sync()).conflicts).toMatchObject([{ field: 'budget' }])
    const amount = 'SELECT limit_amount::float AS amount FROM budgets'
    expect(await both(amount)).toEqual([[{ amount: 20 }], [{ amount: 20 }]])
  })

  it('records a refused budget without wedging the rest of the outbox', async () => {
    const member = await central.members.add(owner, 'M', 'member')
    const { login, password } = await central.members.createLogin(owner, member.id)
    await sync()
    const me: Actor = { ...owner, memberId: member.id, role: 'member' }
    const url = new URL(temps[0]!.dsn)
    url.username = login
    url.password = password
    const asMember = createDatabase({ config: { dsn: url.toString() } })
    const offline = `offline-${randomBytes(4).toString('hex')}`
    try {
      await createBudgetService(local).set(
        { ...me, role: 'owner' },
        { scope: { kind: 'global', id: null }, tiers: [], limit: 5 }
      )
      await cap(local, 9, { ...me, role: 'owner' })
      await local.tickets.comment(me, ticketId, offline)

      const result = await syncDatabases(local.db, asMember)

      expect(result.conflicts).toMatchObject([
        { field: 'budgets', kept: null },
        { field: 'doctor_settings', kept: null }
      ])
      expect(await rows(local, 'SELECT 1 FROM outbox')).toEqual([])
      expect(await both('SELECT 1 FROM budgets')).toEqual([[], []])
      expect((await central.tickets.comments(owner, ticketId)).map((m) => m.body)).toContain(
        offline
      )
      expect(await both(caps)).toEqual([[], []])
    } finally {
      await asMember.close()
      await central.db.query(`DROP OWNED BY ${login}`)
      await central.db.query(`DROP ROLE ${login}`)
    }
  })

  it('carries the doctor cap both ways', async () => {
    await cap(central, 1)
    await sync()
    expect(await both(caps)).toEqual([[{ n: 1 }], [{ n: 1 }]])

    await cap(local, 0)
    expect((await sync()).conflicts).toEqual([])
    expect(await both(caps)).toEqual([[{ n: 0 }], [{ n: 0 }]])
  })

  it('keeps the doctor cap that reached central first', async () => {
    await cap(central, 1)
    await sync()
    await cap(central, 2)
    await cap(local, 3)
    await cap(local, 4)

    expect((await sync()).conflicts).toMatchObject([
      { field: 'doctor_settings', kept: { max_concurrent: 2 }, rejected: { max_concurrent: 3 } },
      { field: 'doctor_settings', kept: { max_concurrent: 2 }, rejected: { max_concurrent: 4 } }
    ])
    expect(await both(caps)).toEqual([[{ n: 2 }], [{ n: 2 }]])
    const logged = `SELECT count(*)::int AS n FROM events WHERE type = 'doctor.conflict'`
    expect(await rows(central, logged)).toEqual([{ n: 2 }])
    expect((await sync()).conflicts).toEqual([])
  })

  it('settles a first cap set on both sides while apart', async () => {
    await cap(central, 1)
    await cap(local, 1)
    expect((await sync()).conflicts).toEqual([])
    expect(await both(caps)).toEqual([[{ n: 1 }], [{ n: 1 }]])
  })

  it('carries machines and finished doctor runs, and one side never stops the other', async () => {
    await addMachine(local, 'mine')
    await addMachine(central, 'theirs')
    const run = (context: EngineContext, key: string, state: string) =>
      context.db.query(
        `INSERT INTO doctor_runs (ticket_id, case_key, state, started_at) VALUES ($1, $2, $3, now())`,
        [ticketId, key, state]
      )
    await run(local, 'a', 'running')
    await local.db.query(`UPDATE doctor_runs SET state = 'reported'`)
    await run(central, 'b', 'running')
    await sync()

    expect(await both('SELECT id FROM machines ORDER BY id')).toEqual([
      [{ id: 'mine' }, { id: 'theirs' }],
      [{ id: 'mine' }, { id: 'theirs' }]
    ])
    const runs = 'SELECT case_key, state FROM doctor_runs ORDER BY case_key'
    expect(await both(runs)).toEqual([
      [
        { case_key: 'a', state: 'reported' },
        { case_key: 'b', state: 'running' }
      ],
      [{ case_key: 'a', state: 'reported' }]
    ])
  })

  it('keeps the latest moment a computer was connected', async () => {
    await addMachine(central, 'm')
    await sync()
    const seen = (context: EngineContext, day: number) =>
      context.db.query(`UPDATE machines SET last_connected_at = $1 WHERE id = 'm'`, [
        new Date(Date.UTC(2026, 0, day))
      ])
    const latest = 'SELECT last_connected_at AS at FROM machines'
    await seen(local, 2)
    await sync()
    expect(await both(latest)).toEqual([
      [{ at: new Date('2026-01-02T00:00:00Z') }],
      [{ at: new Date('2026-01-02T00:00:00Z') }]
    ])
    // It reached the central engine since.
    await seen(central, 4)
    await seen(local, 3)
    await sync()
    expect(await both(latest)).toEqual([
      [{ at: new Date('2026-01-04T00:00:00Z') }],
      [{ at: new Date('2026-01-04T00:00:00Z') }]
    ])
  })

  it('never copies machine secrets', async () => {
    await addMachine(central, 'm')
    await central.db.query(
      `INSERT INTO machine_tokens (machine_id, token_hash) VALUES ('m', 'synthetic-hash')`
    )
    await sync()

    expect(await rows(local, 'SELECT 1 FROM machine_tokens')).toEqual([])
    expect(await rows(local, 'SELECT id FROM machines')).toEqual([{ id: 'm' }])
  })

  it('removes a computer everywhere, but only for a login that may', async () => {
    const member = await central.members.add(owner, 'M', 'member')
    const second = await central.members.add(owner, 'O', 'owner')
    await addMachine(central, 'lost')
    await addMachine(central, 'busy')
    await sync()
    const gone = 'SELECT id FROM machines WHERE removed_at IS NOT NULL ORDER BY id'
    const syncAs = async (memberId: string) => {
      const { login, password } = await central.members.createLogin(owner, memberId)
      const url = new URL(temps[0]!.dsn)
      url.username = login
      url.password = password
      const database = createDatabase({ config: { dsn: url.toString() } })
      try {
        await syncDatabases(local.db, database)
        await syncDatabases(local.db, database)
      } finally {
        await database.close()
        await central.db.query(`DROP OWNED BY ${login}`)
        await central.db.query(`DROP ROLE ${login}`)
      }
    }
    const remove = (id: string, memberId: string) =>
      createMachineService(local).remove({ ...owner, memberId }, id)

    // This computer claims to be an owner; its login is only a member.
    await remove('lost', member.id)
    await syncAs(member.id)
    expect(await both(gone)).toEqual([[], []])

    await central.db.query('UPDATE tickets SET awaiting_launch = false')
    await central.db.query(
      `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
       VALUES ($1, 'busy', 'l', 1, now() + interval '1 hour')`,
      [ticketId]
    )
    await remove('lost', second.id)
    await remove('busy', second.id)
    // A heartbeat that was still on its way.
    await local.db.query(`UPDATE machines SET last_seen_at = now() WHERE id = 'lost'`)
    await syncAs(second.id)
    expect(await both(gone)).toEqual([[{ id: 'lost' }], [{ id: 'lost' }]])
  })
})
