import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type ClaimService, type EngineContext } from '../contracts'
import { createClaimService } from '../claims'
import { createDatabase } from '../db'
import { createMachineService } from '../machines'
import { setTicketStatusWhileClaimed } from '../dispatcher/ticket-status'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createCentralClaimService, linkLocalDatabase, syncDatabases } from '.'
import { pullRunAgents } from './pull'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

function services(temp: TemporaryDatabase, time: string): EngineContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tickets and members read only these
  const context = { db: temp.db, clock: { now: () => new Date(time) } } as EngineContext
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  context.tickets = createTicketService(context)
  return context
}

type Machine = EngineContext & { claims: ClaimService; id: string }

describe.skipIf(!process.env[TEST_DSN_ENV])('claims on the central database', () => {
  const temps: TemporaryDatabase[] = []
  let central: EngineContext
  let a: Machine
  let b: Machine
  let ticketId: string

  async function database(time: string): Promise<EngineContext> {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    await temp.db.migrate()
    return services(temp, time)
  }
  /** A linked machine whose own clock reads `time`, far from central's. */
  async function machine(id: string, time: string): Promise<Machine> {
    const local = await database(time)
    await linkLocalDatabase(local.db, central.db)
    await syncDatabases(local.db, central.db)
    return Object.assign(local, { id, claims: createCentralClaimService(local, central.db) })
  }
  const start = async (on: Machine) => {
    const { version } = await on.tickets.get(owner, ticketId)
    await on.tickets.update(owner, ticketId, version, { status: 'running' })
  }
  const claim = (on: Machine) => on.claims.claim(owner, ticketId, on.id)
  const expireLease = () => central.db.query(`UPDATE claims SET expires_at = now() - interval '1s'`)

  beforeEach(async () => {
    central = await database('2026-01-01T00:00:00Z')
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    await central.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('a', 'owner', 'A', 'computer', true), ('b', 'owner', 'B', 'computer', true)`
    )
    await central.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await startNewTickets(central.db)
    ticketId = (await central.tickets.create(owner, { projectId: 'p', title: 'T' })).id
    a = await machine('a', '2001-01-01T00:00:00Z')
    b = await machine('b', '2099-01-01T00:00:00Z')
  })
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((temp) => temp.drop()))
  })

  it('gives two machines asking at once exactly one claim', async () => {
    const granted = await Promise.all([claim(a), claim(b)])
    expect(granted.filter(Boolean)).toHaveLength(1)
  })

  it('publishes the machine and keeps a local copy of its claim until release', async () => {
    await a.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('c', 'owner', 'C', 'computer', true)`
    )
    const mine = (await a.claims.claim(owner, ticketId, 'c'))!
    const copy = () => a.db.query('SELECT lease_id FROM claims')
    expect(await copy()).toEqual([{ lease_id: mine.leaseId }])
    await a.claims.release(owner, mine)
    expect(await copy()).toEqual([])
  })

  it('brings "run agents" off down from central, keeping a toggle not yet pushed', async () => {
    await a.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('c', 'owner', 'C', 'computer', true)`
    )
    const asC = () => a.claims.claim(owner, ticketId, 'c')
    await a.claims.release(owner, (await asC())!)
    await central.db.query(`UPDATE machines SET run_agents = false WHERE id = 'c'`)
    await expect(asC()).rejects.toMatchObject({ code: 'forbidden' })

    const machines = createMachineService(a)
    expect((await machines.get(owner, 'c')).runAgents).toBe(false)

    await machines.setRunAgents(owner, 'c', true)
    await pullRunAgents(a.db, central.db)
    expect((await machines.get(owner, 'c')).runAgents).toBe(true)
    expect(await asC()).not.toBeNull()
  })

  it('leases by central time and fences the machine that lost the claim', async () => {
    const first = (await claim(a))!
    // b's clock is decades ahead, yet a's lease is still live.
    expect(await claim(b)).toBeNull()
    expect(await a.claims.holds(owner, first)).toBe(true)

    await start(a)
    await a.tickets.comment(owner, ticketId, 'written offline')
    await expireLease()
    expect((await claim(b))?.claimNumber).toBe(first.claimNumber + 1)
    await expect(a.claims.heartbeat(owner, first)).rejects.toMatchObject({ code: 'claim-lost' })

    const { conflicts } = await syncDatabases(a.db, central.db)
    expect(conflicts).toEqual([
      {
        ticketId,
        field: 'status',
        kept: 'open',
        rejected: 'running',
        claimLost: true,
        claimNumber: first.claimNumber + 1
      }
    ])
    expect((await central.tickets.get(owner, ticketId)).status).toBe('needs-owner')
    expect((await central.tickets.comments(owner, ticketId)).map((m) => m.body)).toEqual([
      'written offline'
    ])
    const flags = await central.db.query(`SELECT data FROM events WHERE type = 'ticket.conflict'`)
    expect(flags).toHaveLength(1)
  })

  it('accepts the status change of the machine that holds the claim', async () => {
    await claim(a)
    await start(a)
    expect((await syncDatabases(a.db, central.db)).conflicts).toEqual([])
    expect((await central.tickets.get(owner, ticketId)).status).toBe('running')
  })

  it('takes a run result after the lease lapsed, but not once the claim is gone', async () => {
    await a.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('c', 'owner', 'C', 'computer', true)`
    )
    const mine = (await a.claims.claim(owner, ticketId, 'c'))!
    const finish = async (status: 'done' | 'open') => {
      await setTicketStatusWhileClaimed(a, owner, mine, status, '')
      return (await a.tickets.get(owner, ticketId)).status
    }
    await a.db.query(`UPDATE claims SET expires_at = '2000-01-01'`)
    expect(await finish('done')).toBe('done')

    await a.claims.release(owner, mine)
    expect(await finish('open')).toBe('done')
  })

  it('keeps a result finished offline after recovery requeued the ticket, and flags it', async () => {
    const run: Actor = { kind: 'engine', memberId: 'owner', machineId: 'a', role: 'owner' }
    const mine = (await a.claims.claim(run, ticketId, 'a'))!
    expect(await setTicketStatusWhileClaimed(a, run, mine, 'running', '')).toBe(true)
    await syncDatabases(a.db, central.db)

    // While a is offline its lease lapses, and recovery queues the ticket again.
    await expireLease()
    const queued = await central.tickets.get(owner, ticketId)
    await central.tickets.update(owner, ticketId, queued.version, {
      status: 'open',
      reason: 'Queued again after its lease expired'
    })
    const recovery: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
    await createClaimService(central).release(recovery, mine, true)
    expect(await setTicketStatusWhileClaimed(a, run, mine, 'done', '')).toBe(true)

    const { conflicts } = await syncDatabases(a.db, central.db)
    expect(conflicts).toEqual([
      {
        ticketId,
        field: 'status',
        kept: 'done',
        rejected: 'open',
        lateOffline: true,
        claimNumber: mine.claimNumber
      }
    ])
    expect(await central.tickets.get(owner, ticketId)).toMatchObject({ status: 'done', reason: '' })
    expect(await a.tickets.get(owner, ticketId)).toMatchObject({ status: 'done', reason: '' })
  })

  it('grants nothing while central is unreachable, keeping local work', async () => {
    const held = (await claim(a))!
    const url = new URL(process.env[TEST_DSN_ENV]!)
    url.pathname = '/quibo_no_such_database'
    const gone = createDatabase({ config: { dsn: url.toString() } })
    const offline = createCentralClaimService(a, gone)
    const other = await a.tickets.create(owner, { projectId: 'p', title: 'made offline' })

    for (const id of [ticketId, other.id]) {
      await expect(offline.claim(owner, id, 'a')).rejects.toMatchObject({ code: 'offline' })
    }
    expect(await offline.holds(owner, held)).toBe(false)
    await expect(offline.heartbeat(owner, held)).rejects.toMatchObject({ code: 'offline' })
    // Only the copy of the claim granted while online.
    expect(await a.db.query('SELECT ticket_id FROM claims')).toEqual([{ ticket_id: ticketId }])
    await gone.close()
  })
})
