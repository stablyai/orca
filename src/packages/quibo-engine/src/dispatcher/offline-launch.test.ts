import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_DSN_ENV, type Actor, type Approval, type EngineContext } from '../contracts'
import { createClaimService } from '../claims'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createMachineService } from '../machines'
import { createFakeRunner } from '../runner/fake'
import { syncDatabases } from '../sync'
import { linkLocalDatabase } from '../sync/link'
import { createCentralClaimService } from '../sync/central-claims'
import { createWorkflowService } from '../workflows'
import { createDispatcher } from '.'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('a launch while the central database is down', () => {
  let central: TemporaryDatabase
  let local: TemporaryDatabase
  let context: EngineContext
  let dispatcher: ReturnType<typeof createDispatcher>
  let started: number
  let goOnline: () => void

  beforeEach(async () => {
    central = await createTemporaryDatabase()
    local = await createTemporaryDatabase()
    await central.db.migrate()
    await startNewTickets(central.db)
    await local.db.migrate()
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    await central.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await linkLocalDatabase(local.db, central.db)
    await syncDatabases(local.db, central.db)
    for (const { db } of [central, local]) {
      await db.query(
        `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at, max_concurrent)
         VALUES ('host', 'owner', 'Host', 'computer', true, now(), 1)`
      )
    }

    const partial = {
      config: { options: { dispatcher: { machineId: 'host', intervalMs: 20 } } },
      clock: { now: () => new Date('2026-01-01T00:00:00Z') },
      db: local.db,
      approvals: { list: async (): Promise<Approval[]> => [] },
      budget: { mayClaim: async () => ({ allowed: true }), record: async () => {} }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    context = partial as unknown as EngineContext
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    context.machines = createMachineService(context)
    context.workflows = createWorkflowService(context)

    const runner = createFakeRunner(context)
    started = 0
    context.runner = {
      ...runner,
      start: (request) => {
        started += 1
        return runner.start(request)
      },
      outcome: () => new Promise(() => {})
    }
    const unreachable = createDatabase({
      config: { ...context.config, dsn: 'postgres:///quibo_no_such_database?host=/tmp' }
    })
    context.claims = createCentralClaimService(context, unreachable)
    goOnline = () => {
      context.claims = createCentralClaimService(context, central.db)
    }
    dispatcher = createDispatcher(context)
  })

  afterEach(async () => {
    // The run is held open for good, so the dispatcher is not stopped: stop() would wait on it.
    await local.drop()
    await central.drop()
  })

  const launch = async () => {
    const ticket = await context.tickets.create(owner, { projectId: 'p', title: 'T' })
    await syncDatabases(local.db, central.db)
    await dispatcher.launch(owner, ticket.id)
    return ticket
  }

  const centralClaims = () => central.db.query('SELECT ticket_id FROM claims')

  it('waits without starting, then starts exactly once', async () => {
    const ticket = await launch()
    await dispatcher.launch(owner, ticket.id)
    expect(started).toBe(0)
    expect(await dispatcher.waitingToSync(owner)).toBe(1)
    expect(await centralClaims()).toEqual([])

    // Run status writes still check the local claim table, so the grant here is a local one.
    context.claims = createClaimService(context)
    await dispatcher.launch(owner, ticket.id)
    await dispatcher.launch(owner, ticket.id)
    await vi.waitFor(() => expect(started).toBe(1))
    expect(await local.db.query('SELECT claim_number FROM claims')).toHaveLength(1)
    expect(await local.db.query('SELECT 1 FROM pending_launches')).toEqual([])
  })

  it('is dropped when the ticket was finished elsewhere meanwhile', async () => {
    const ticket = await launch()
    const there = { ...context, db: central.db }
    there.events = createEventStore(there)
    await createTicketService(there).update(owner, ticket.id, ticket.version, { status: 'done' })

    goOnline()
    await dispatcher.launch(owner, ticket.id)
    expect(started).toBe(0)
    expect(await centralClaims()).toEqual([])
    expect(await dispatcher.waitingToSync(owner)).toBe(0)
  })
})
