import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClaimService } from '../claims'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type RunRequest,
  type Ticket
} from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createMachineService } from '../machines'
import { createFakeRunner } from '../runner/fake'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { createDispatcher } from '../dispatcher'
import { createRecovery } from '.'

const START = new Date('2026-01-01T00:00:00Z')
const HOUR_MS = 3_600_000

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: null, machineId: 'host', role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('recovery', () => {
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
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, $1)`,
      [START]
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)

    const config = {
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake' as const,
      options: {
        dispatcher: { machineId: 'host' },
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

  /** A ticket as a dispatcher leaves it mid-run: claimed, `running`, optionally with an agent. */
  const running = async (withAgent: boolean) => {
    const created = await context.tickets.create(owner, { projectId: 'p', title: 'T' })
    const claim = await context.claims.claim(engine, created.id, 'host')
    const current = await context.tickets.get(engine, created.id)
    const ticket = await context.tickets.update(engine, created.id, current.version, {
      status: 'running'
    })
    if (withAgent) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: all the fake reads
      await context.runner.start({ ticket, claimNumber: claim?.claimNumber } as RunRequest)
    }
    return { ticket, claim: claim! }
  }

  const statusOf = async (ticket: Ticket) => (await context.tickets.get(owner, ticket.id)).status

  it('requeues an expired lease only when no agent can be left', async () => {
    const { ticket } = await running(false)
    await recovery.reconcile()
    expect(await statusOf(ticket)).toBe('running')

    now = new Date(START.getTime() + HOUR_MS)
    const watched = await running(true)
    // An agent from before a restart, which the new runner cannot vouch for.
    const unsure = await running(false)
    const runner = context.runner
    const gone = { id: 'gone', ticketId: unsure.ticket.id, workspacePath: null }
    context.runner = { ...runner, sessions: async () => [...(await runner.sessions()), gone] }
    now = new Date(START.getTime() + 2 * HOUR_MS)
    await recovery.reconcile()

    expect(await statusOf(ticket)).toBe('open')
    expect(await statusOf(watched.ticket)).toBe('running')
    expect(await statusOf(unsure.ticket)).toBe('needs-owner')
  })

  it('stays stopping until the agent is dead and its claim is gone', async () => {
    const { ticket, claim } = await running(true)
    await recovery.cancel(owner, ticket.id)

    expect(await statusOf(ticket)).toBe('stopping')
    const [session] = await context.runner.sessions()
    expect(await context.runner.state(session!)).toBe('dead')

    await context.claims.release(engine, claim)
    await recovery.reconcile()
    expect(await statusOf(ticket)).toBe('cancelled')
  })

  it('records a deletion once, however often it is asked', async () => {
    const { ticket } = await running(false)
    await Promise.all([recovery.remove(owner, ticket.id), recovery.remove(owner, ticket.id)])
    await recovery.remove(owner, ticket.id)

    const history = await context.tickets.history(owner, ticket.id)
    expect(history.filter((event) => event.type === 'ticket.deleted')).toHaveLength(1)
  })

  describe('after a restart with an expired lease', () => {
    const claimRows = async (ticketId: string) =>
      context.db.query(`SELECT 1 FROM claims WHERE ticket_id = $1`, [ticketId])

    /** Makes every session of the fake runner report `state`, as the real runner would. */
    const reportState = (state: 'live' | 'dead' | 'cannot-tell') => {
      const runner = context.runner
      context.runner = { ...runner, state: async () => state }
    }

    it('adopts a live session without starting a second agent', async () => {
      const { ticket } = await running(true)
      reportState('live')
      const start = vi.spyOn(context.runner, 'start')
      const adopt = vi.spyOn(context.dispatcher, 'adopt')
      now = new Date(START.getTime() + 2 * HOUR_MS)

      await recovery.reconcile()

      expect(await statusOf(ticket)).toBe('running')
      expect(start).not.toHaveBeenCalled()
      expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ id: ticket.id }))
    })

    it('requeues a dead session with a reason and drops the lapsed claim', async () => {
      const { ticket } = await running(true)
      reportState('dead')
      now = new Date(START.getTime() + 2 * HOUR_MS)

      await recovery.reconcile()

      const current = await context.tickets.get(owner, ticket.id)
      expect(current.status).toBe('open')
      expect(current.reason).toBe('Queued again after its lease expired')
      expect(await claimRows(ticket.id)).toHaveLength(0)
    })

    it('moves a cannot-tell session to needs-owner and keeps the claim', async () => {
      const { ticket } = await running(true)
      reportState('cannot-tell')
      now = new Date(START.getTime() + 2 * HOUR_MS)

      await recovery.reconcile()

      const current = await context.tickets.get(owner, ticket.id)
      expect(current.status).toBe('needs-owner')
      expect(current.reason).toBe('Cannot tell whether the earlier agent is still running')
      expect(await claimRows(ticket.id)).toHaveLength(1)
      expect(await context.claims.get(engine, ticket.id)).not.toBeNull()
    })

    it('cancels a stopping ticket only after its live agent is confirmed dead', async () => {
      const { ticket } = await running(true)
      const current = await context.tickets.get(engine, ticket.id)
      await context.tickets.update(engine, ticket.id, current.version, {
        status: 'stopping',
        reason: 'Cancelled: waiting for the agent to stop'
      })
      const stop = vi.spyOn(context.runner, 'stop')
      now = new Date(START.getTime() + 2 * HOUR_MS)

      await recovery.reconcile()

      expect(stop).toHaveBeenCalledTimes(1)
      expect(await statusOf(ticket)).toBe('cancelled')
    })

    it('keeps a stopping ticket stopping while its agent refuses to die', async () => {
      const { ticket } = await running(true)
      const current = await context.tickets.get(engine, ticket.id)
      await context.tickets.update(engine, ticket.id, current.version, {
        status: 'stopping',
        reason: 'Cancelled: waiting for the agent to stop'
      })
      const runner = context.runner
      context.runner = { ...runner, state: async () => 'live', stop: async () => {} }
      now = new Date(START.getTime() + 2 * HOUR_MS)

      await recovery.reconcile()

      expect(await statusOf(ticket)).toBe('stopping')
    })
  })
})
