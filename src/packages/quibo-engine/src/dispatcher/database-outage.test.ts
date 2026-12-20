import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineError, TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import { createClaimService } from '../claims'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createMachineService } from '../machines'
import { createFakeRunner } from '../runner/fake'
import { createWorkflowService } from '../workflows'
import { createDispatcher } from '.'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('a database outage while an agent runs', () => {
  let temporary: TemporaryDatabase

  beforeEach(async () => {
    temporary = await createTemporaryDatabase()
    await temporary.db.migrate()
    await temporary.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    await temporary.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temporary.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, now())`
    )
  })

  afterEach(async () => {
    await temporary.drop()
  })

  it('keeps the result and does not run the agent again', async () => {
    let down = false
    let refused = 0
    const reach = <T>(work: () => Promise<T>): Promise<T> => {
      if (!down) {
        return work()
      }
      refused += 1
      return Promise.reject(new EngineError('offline', 'The database is unreachable'))
    }
    const partial = {
      config: { options: { dispatcher: { machineId: 'host', intervalMs: 20 } } },
      clock: { now: () => new Date('2026-01-01T00:00:00Z') },
      db: {
        ...temporary.db,
        query: (sql: string, params?: unknown[]) => reach(() => temporary.db.query(sql, params)),
        transaction: <T>(work: Parameters<typeof temporary.db.transaction<T>>[0]) =>
          reach(() => temporary.db.transaction(work))
      },
      approvals: { list: async () => [] },
      budget: { mayClaim: async () => ({ allowed: true }), record: async () => {} }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    const context = partial as unknown as EngineContext
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    context.machines = createMachineService(context)
    context.workflows = createWorkflowService(context)
    context.claims = createClaimService(context)
    const runner = createFakeRunner(context)
    let started = 0
    let finishAgent = () => {}
    context.runner = {
      ...runner,
      start: (request) => {
        started += 1
        return runner.start(request)
      },
      outcome: () =>
        new Promise((resolve) => {
          finishAgent = () => resolve({ kind: 'done', summary: '', cost: 0 })
        })
    }
    const dispatcher = createDispatcher(context)

    const ticket = await context.tickets.create(owner, { projectId: 'p', title: 'T' })
    await dispatcher.launch(owner, ticket.id)
    await vi.waitFor(() => expect(started).toBe(1))
    down = true
    finishAgent()
    await vi.waitFor(() => expect(refused).toBeGreaterThan(5))
    down = false

    await vi.waitFor(async () =>
      expect((await context.tickets.get(owner, ticket.id)).status).toBe('done')
    )
    await vi.waitFor(async () =>
      expect(await temporary.db.query('SELECT ticket_id FROM claims')).toEqual([])
    )
    expect(started).toBe(1)
    await dispatcher.stop()
  })
})
