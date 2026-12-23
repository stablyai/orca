import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClaimService } from '../claims'
import {
  CLAIM_LEASE_MS,
  TEST_DSN_ENV,
  type Actor,
  type Claim,
  type EngineContext,
  type Id
} from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createDispatcher } from '../dispatcher'
import { setTicketStatusWhileClaimed } from '../dispatcher/ticket-status'
import { createMachineService } from '../machines'
import { createFakeRunner } from '../runner/fake'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { createRecovery } from '.'

const START = new Date('2026-01-01T00:00:00Z')

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: null, machineId: 'host', role: 'owner' }
const machineA: Actor = { kind: 'machine', memberId: null, machineId: 'a', role: 'member' }
const machineB: Actor = { kind: 'machine', memberId: null, machineId: 'b', role: 'member' }

describe.skipIf(!process.env[TEST_DSN_ENV])('offline dual-machine claim contention', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let recovery: ReturnType<typeof createRecovery>
  let now: Date

  beforeEach(async () => {
    now = START
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await startNewTickets(temp.db)
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('host', 'owner', 'Host', 'computer', true),
              ('a', 'owner', 'A', 'computer', true),
              ('b', 'owner', 'B', 'computer', true)`
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)

    const config = {
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake' as const,
      options: {
        dispatcher: { machineId: 'host' },
        recovery: { intervalMs: 1_000_000_000 },
        fakeRunner: { default: { outcome: 'hang' } }
      }
    }
    const partial = { config, clock: { now: () => now } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    context = partial as unknown as EngineContext
    context.db = createDatabase(context)
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    context.claims = createClaimService(context)
    context.machines = createMachineService(context)
    context.workflows = createWorkflowService(context)
    context.runner = createFakeRunner(context)
    context.dispatcher = createDispatcher(context)
    recovery = createRecovery(context)
  })

  afterEach(async () => {
    recovery.stop()
    await context.db.close()
    await temp.drop()
  })

  const advancePastLease = () => {
    now = new Date(now.getTime() + CLAIM_LEASE_MS)
  }

  /** Machine A claims an open ticket and starts running it, then goes silent. */
  const machineAStarts = async (): Promise<{ id: Id; claimA: Claim }> => {
    const created = await context.tickets.create(owner, { projectId: 'p', title: 'T' })
    const claimA = await context.claims.claim(machineA, created.id, 'a')
    if (!claimA) {
      throw new Error('machine A should claim an open ticket')
    }
    const current = await context.tickets.get(engine, created.id)
    await context.tickets.update(engine, created.id, current.version, { status: 'running' })
    return { id: created.id, claimA }
  }

  const statusOf = async (id: Id) => (await context.tickets.get(owner, id)).status

  const setsStatus = (data: unknown, status: string): boolean =>
    typeof data === 'object' &&
    data !== null &&
    'changes' in data &&
    typeof data.changes === 'object' &&
    data.changes !== null &&
    'status' in data.changes &&
    data.changes.status === status

  const finishedRecords = async (id: Id) =>
    (await context.tickets.history(owner, id)).filter(
      (event) => event.type === 'ticket.updated' && setsStatus(event.data, 'done')
    )

  it('refuses machine A everywhere once recovery requeued its ticket and machine B claimed it', async () => {
    const { id, claimA } = await machineAStarts()
    advancePastLease()
    await recovery.reconcile()
    expect(await statusOf(id)).toBe('open')

    const claimB = await context.claims.claim(machineB, id, 'b')
    expect(claimB?.claimNumber).toBe(2)
    const current = await context.tickets.get(engine, id)
    await context.tickets.update(engine, id, current.version, { status: 'running' })

    await expect(context.claims.heartbeat(machineA, claimA)).rejects.toMatchObject({
      code: 'claim-lost'
    })
    await expect(context.claims.renew(machineA, claimA)).rejects.toMatchObject({
      code: 'claim-lost'
    })
    await expect(context.claims.release(machineA, claimA)).rejects.toMatchObject({
      code: 'claim-lost'
    })

    expect(await setTicketStatusWhileClaimed(context, machineA, claimA, 'done', 'A finished')).toBe(
      false
    )
    expect(await statusOf(id)).toBe('running')
    expect(await finishedRecords(id)).toHaveLength(0)
    expect(await context.claims.holds(machineB, claimB!)).toBe(true)
  })

  it('lets machine A take back a lapsed claim that nobody claimed and restores running', async () => {
    const { id, claimA } = await machineAStarts()
    advancePastLease()
    await recovery.reconcile()
    expect(await statusOf(id)).toBe('open')

    const back = await context.claims.renew(machineA, claimA)

    expect(back).toMatchObject({ ticketId: id, machineId: 'a', claimNumber: 1 })
    expect(await statusOf(id)).toBe('running')
    expect(await context.claims.holds(machineA, back)).toBe(true)
    expect(await setTicketStatusWhileClaimed(context, machineA, back, 'done', 'A finished')).toBe(
      true
    )
    expect(await statusOf(id)).toBe('done')
  })

  it('lets machine A take back its own expired claim when recovery never swept it', async () => {
    const { id, claimA } = await machineAStarts()
    advancePastLease()

    const back = await context.claims.renew(machineA, claimA)

    expect(back).toMatchObject({ ticketId: id, machineId: 'a', claimNumber: 1 })
    expect(await statusOf(id)).toBe('running')
    expect(await context.claims.holds(machineA, back)).toBe(true)
  })

  it.each(['done', 'cancelled'] as const)(
    'refuses machine A a lapsed claim on a ticket that already became %s',
    async (finished) => {
      const { id, claimA } = await machineAStarts()
      if (finished === 'done') {
        expect(
          await setTicketStatusWhileClaimed(context, machineA, claimA, 'done', 'A finished')
        ).toBe(true)
      } else {
        const current = await context.tickets.get(engine, id)
        await context.tickets.update(engine, id, current.version, {
          status: 'cancelled',
          reason: 'Cancelled'
        })
      }
      advancePastLease()

      await expect(context.claims.renew(machineA, claimA)).rejects.toMatchObject({
        code: 'claim-lost'
      })
      expect(await context.claims.holds(machineA, claimA)).toBe(false)
      expect(await context.claims.get(owner, id)).toBeNull()
      expect(await statusOf(id)).toBe(finished)
    }
  )

  it('gives two machines racing to claim an open ticket exactly one claim', async () => {
    const created = await context.tickets.create(owner, { projectId: 'p', title: 'T' })
    const otherConnection = temp.connect()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claims reads only these three
    const second = createClaimService({
      db: otherConnection,
      events: context.events,
      clock: context.clock
    } as unknown as Pick<EngineContext, 'db' | 'events' | 'clock'>)

    const results = await Promise.all([
      context.claims.claim(machineA, created.id, 'a'),
      second.claim(machineB, created.id, 'b')
    ])

    const winners = results.filter((claim) => claim !== null)
    expect(winners).toHaveLength(1)
    expect(winners[0]).toMatchObject({ machineId: expect.stringMatching(/^[ab]$/), claimNumber: 1 })
    const claimed = (await context.tickets.history(owner, created.id)).filter(
      (event) => event.type === 'claim.claimed'
    )
    expect(claimed).toHaveLength(1)
    expect(await context.claims.get(owner, created.id)).toEqual(winners[0])
  })
})
