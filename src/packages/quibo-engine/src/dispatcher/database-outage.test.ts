import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAIM_HEARTBEAT_MS,
  CLAIM_LEASE_MS,
  EngineError,
  TEST_DSN_ENV,
  type Actor,
  type EngineContext
} from '../contracts'
import { createClaimService } from '../claims'
import { createRecovery } from '../recovery'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createMachineService } from '../machines'
import { createFakeRunner } from '../runner/fake'
import { createWorkflowService } from '../workflows'
import { createBudgetService } from '../budget'
import { createDispatcher } from '.'
import { replayUnsent } from './unsent'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

type Launched = {
  context: EngineContext
  dispatcher: ReturnType<typeof createDispatcher>
  ticket: { id: string }
  started: () => number
}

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
    vi.useRealTimers()
    await temporary.drop()
  })

  async function launchAgent(unsentDir?: string) {
    let down = false
    let refused = 0
    let now = Date.parse('2026-01-01T00:00:00Z')
    const reach = <T>(work: () => Promise<T>): Promise<T> => {
      if (!down) {
        return work()
      }
      refused += 1
      return Promise.reject(new EngineError('offline', 'The database is unreachable'))
    }
    const partial = {
      config: { options: { dispatcher: { machineId: 'host', intervalMs: 20, unsentDir } } },
      clock: { now: () => new Date(now) },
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
    let stopped = 0
    let finishAgent = (_summary?: string, _cost?: number) => {}
    context.runner = {
      ...runner,
      start: (request) => {
        started += 1
        return runner.start(request)
      },
      stop: (session) => {
        stopped += 1
        return runner.stop(session)
      },
      outcome: () =>
        new Promise((resolve) => {
          finishAgent = (summary = '', cost = 0) => resolve({ kind: 'done', summary, cost })
        })
    }
    const dispatcher = createDispatcher(context)

    const ticket = await context.tickets.create(owner, { projectId: 'p', title: 'T' })
    await dispatcher.launch(owner, ticket.id)
    await vi.waitFor(() => expect(started).toBe(1))
    return {
      context,
      dispatcher,
      ticket,
      started: () => started,
      stopped: () => stopped,
      finishAgent: (summary?: string, cost?: number) => finishAgent(summary, cost),
      goDown: () => (down = true),
      comeBack: () => (down = false),
      outlastLease: () => (now += CLAIM_LEASE_MS + 1),
      refused: () => refused
    }
  }

  async function expectKept({ context, dispatcher, ticket, started }: Launched) {
    await vi.waitFor(async () =>
      expect((await context.tickets.get(owner, ticket.id)).status).toBe('done')
    )
    await vi.waitFor(async () =>
      expect(await temporary.db.query('SELECT ticket_id FROM claims')).toEqual([])
    )
    expect(started()).toBe(1)
    await dispatcher.stop()
  }

  it('keeps the result and does not run the agent again', async () => {
    const run = await launchAgent()
    run.goDown()
    run.finishAgent()
    await vi.waitFor(() => expect(run.refused()).toBeGreaterThan(5))
    run.comeBack()
    await expectKept(run)
  })

  it('keeps it when recovery sweeps first after an outage longer than the lease', async () => {
    const run = await launchAgent()
    run.goDown()
    run.finishAgent()
    await vi.waitFor(() => expect(run.refused()).toBeGreaterThan(0))
    run.outlastLease()
    run.comeBack()
    const recovery = createRecovery(run.context)
    await recovery.reconcile()
    recovery.stop()
    await expectKept(run)
  })

  /** Another machine, still connected, sweeping after the lease ran out here. */
  async function sweepFromElsewhere(run: Launched) {
    await temporary.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('other', 'owner', 'Other', 'computer', true, now())`
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a spread of a whole context
    const other = {
      ...run.context,
      config: { options: { dispatcher: { machineId: 'other' } } },
      db: temporary.db
    } as unknown as EngineContext
    other.events = createEventStore(other)
    other.members = createMemberService(other)
    other.tickets = createTicketService(other)
    other.machines = createMachineService(other)
    other.claims = createClaimService(other)
    other.dispatcher = createDispatcher(other)
    const recovery = createRecovery(other)
    await recovery.reconcile()
    recovery.stop()
    expect(await temporary.db.query('SELECT ticket_id FROM claims')).toEqual([])
    return other
  }

  async function finishDuringLongOutage() {
    const run = await launchAgent()
    run.goDown()
    run.finishAgent()
    await vi.waitFor(() => expect(run.refused()).toBeGreaterThan(0))
    run.outlastLease()
    return run
  }

  it('takes its claim back when another machine released it first', async () => {
    const run = await finishDuringLongOutage()
    await sweepFromElsewhere(run)
    run.comeBack()
    await expectKept(run)
  })

  it('keeps the notes of a run whose claim another machine took', async () => {
    const run = await launchAgent()
    run.goDown()
    run.finishAgent('did it')
    await vi.waitFor(() => expect(run.refused()).toBeGreaterThan(0))
    run.outlastLease()
    const other = await sweepFromElsewhere(run)
    await other.claims.claim(owner, run.ticket.id, 'other')
    run.comeBack()
    await vi.waitFor(async () =>
      expect(await temporary.db.query('SELECT body FROM messages')).toEqual([{ body: 'did it' }])
    )
    await run.dispatcher.stop()
    expect((await run.context.tickets.get(owner, run.ticket.id)).status).not.toBe('done')
  })

  it('stands down when another machine already claimed the ticket', async () => {
    const run = await finishDuringLongOutage()
    const other = await sweepFromElsewhere(run)
    await other.claims.claim(owner, run.ticket.id, 'other')
    run.comeBack()
    await vi.waitFor(() => expect(run.stopped()).toBe(1))
    await run.dispatcher.stop()
    expect(await temporary.db.query('SELECT machine_id FROM claims')).toEqual([
      { machine_id: 'other' }
    ])
    expect((await run.context.tickets.get(owner, run.ticket.id)).status).not.toBe('done')
    expect(run.started()).toBe(1)
  })

  it('leaves the agent working when the heartbeat fires after the lease ran out', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const run = await launchAgent()
    run.goDown()
    run.outlastLease()
    run.comeBack()
    let beat: Promise<unknown> | undefined
    for (const how of ['heartbeat', 'renew'] as const) {
      const send = run.context.claims[how]
      run.context.claims[how] = (actor, ref) => {
        const sent = send(actor, ref)
        beat = sent.catch(() => {})
        return sent
      }
    }
    await vi.advanceTimersByTimeAsync(CLAIM_HEARTBEAT_MS)
    await beat
    const recovery = createRecovery(run.context)
    await recovery.reconcile()
    recovery.stop()
    expect(run.stopped()).toBe(0)
    run.finishAgent()
    await expectKept(run)
  })

  it('posts the notes a stopped engine left on disk after losing the claim', async () => {
    const unsentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-unsent-'))
    try {
      const run = await launchAgent(unsentDir)
      run.goDown()
      run.finishAgent('did it')
      await vi.waitFor(() => expect(run.refused()).toBeGreaterThan(0))
      await run.dispatcher.stop()
      run.outlastLease()
      const other = await sweepFromElsewhere(run)
      await other.claims.claim(owner, run.ticket.id, 'other')
      run.comeBack()
      await replayUnsent(run.context)

      expect(await temporary.db.query('SELECT body FROM messages')).toEqual([{ body: 'did it' }])
      expect((await run.context.tickets.get(owner, run.ticket.id)).status).not.toBe('done')
      expect(fs.readdirSync(unsentDir)).toEqual([])
    } finally {
      fs.rmSync(unsentDir, { recursive: true, force: true })
    }
  })

  it('writes what a stopped engine left on disk exactly once', async () => {
    const unsentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-unsent-'))
    const copy = `${unsentDir}-copy`
    try {
      const run = await launchAgent(unsentDir)
      run.context.budget = createBudgetService(run.context)
      run.goDown()
      run.finishAgent('did it', 2)
      await vi.waitFor(() => expect(run.refused()).toBeGreaterThan(0))
      await run.dispatcher.stop()
      fs.cpSync(unsentDir, copy, { recursive: true })
      run.comeBack()
      await replayUnsent(run.context)
      // The same files again, as after a crash between writing and deleting them.
      fs.cpSync(copy, unsentDir, { recursive: true })
      await replayUnsent(run.context)

      expect(await temporary.db.query('SELECT amount::float FROM spend')).toEqual([{ amount: 2 }])
      expect(await temporary.db.query(`SELECT body FROM messages WHERE body = 'did it'`)).toEqual([
        { body: 'did it' }
      ])
      expect((await run.context.tickets.get(owner, run.ticket.id)).status).toBe('done')
      expect(await temporary.db.query('SELECT ticket_id FROM claims')).toEqual([])
      expect(fs.readdirSync(unsentDir)).toEqual([])
    } finally {
      fs.rmSync(unsentDir, { recursive: true, force: true })
      fs.rmSync(copy, { recursive: true, force: true })
    }
  })
})
