import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApprovalService } from '../approvals'
import { createClaimService } from '../claims'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type RunOutcome,
  type RunSession,
  type TicketStatus,
  type WorkflowStep
} from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createMachineService } from '../machines'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { createDispatcher } from '.'

const START = Date.parse('2026-01-01T12:00:00Z')
const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: 'owner', machineId: 'host', role: 'owner' }
const agent = (name: string): WorkflowStep => ({ name, needsApproval: false, kind: 'agent' })
const person = (name: string): WorkflowStep => ({ name, needsApproval: true, kind: 'person' })

describe.skipIf(!process.env[TEST_DSN_ENV])('person steps', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let dispatcher: ReturnType<typeof createDispatcher>
  let started: string[]
  let cleaned: string[]
  let outcome: RunOutcome

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, $1)`,
      [new Date(START)]
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    let tick = 0
    const partial = {
      config: {
        dsn: temp.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake' as const,
        options: {
          dispatcher: {
            machineId: 'host',
            intervalMs: 20,
            minFreeDiskBytes: 0,
            minFreeMemoryBytes: 0
          }
        }
      },
      clock: { now: () => new Date(START + tick++) },
      budget: { mayClaim: async () => ({ allowed: true }), record: async () => {} }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    context = partial as unknown as EngineContext
    context.db = createDatabase(context)
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    context.claims = createClaimService(context)
    context.machines = createMachineService(context)
    context.workflows = createWorkflowService(context)
    context.approvals = createApprovalService(context)

    started = []
    cleaned = []
    outcome = { kind: 'done', cost: 0, summary: '' }
    const sessions: RunSession[] = []
    // Outlives a dispatcher, as the agents of a real runner outlive the engine.
    context.runner = {
      start: async ({ ticket, step }) => {
        started.push(step.name)
        const session = { id: step.name, ticketId: ticket.id, workspacePath: null }
        sessions.push(session)
        return session
      },
      outcome: async () => outcome,
      state: async () => 'dead',
      sessions: async () => sessions,
      stop: async () => {},
      cleanup: async ({ id }) => {
        cleaned.push(id)
        return null
      }
    }
    dispatcher = createDispatcher(context)
  })

  afterEach(async () => {
    await dispatcher.stop()
    await context.db.close()
    await temp.drop()
  })

  const saveFlow = (...steps: WorkflowStep[]) =>
    context.workflows.save(owner, {
      name: 'flow',
      steps,
      runner: { kind: 'any' },
      requiredSecrets: []
    })
  const createTicket = async () =>
    (await context.tickets.create(owner, { projectId: 'p', title: 'T', workflowName: 'flow' })).id
  const restart = async () => {
    dispatcher = createDispatcher(context)
    await dispatcher.start()
  }
  const reaches = (id: string, status: TicketStatus) =>
    expect
      .poll(async () => (await context.tickets.get(owner, id)).status, { timeout: 5_000 })
      .toBe(status)
  const asked = async (id: string) =>
    (await context.approvals.list(owner, id)).map(({ step, decision }) => `${step} ${decision}`)
  const waitsAt = async (id: string, step: string) => {
    let pending: string | undefined
    await expect
      .poll(
        async () => {
          const open = (await context.approvals.list(owner, id)).find(
            (approval) => approval.step === step && approval.decision === 'pending'
          )
          pending = open?.id
          return pending !== undefined
        },
        { timeout: 5_000 }
      )
      .toBe(true)
    await reaches(id, 'needs-approval')
    return pending!
  }
  const decide = async (id: string, step: string, decision: 'approved' | 'rejected') =>
    context.approvals.decide(owner, await waitsAt(id, step), decision)
  const move = async (id: string, status: TicketStatus) => {
    const { version } = await context.tickets.get(owner, id)
    await context.tickets.update(owner, id, version, { status })
  }

  it('starts no agent when approved, goes on, and cleans up after a last one', async () => {
    await saveFlow(agent('build'), person('approve'), agent('ship'), person('sign-off'))
    const id = await createTicket()
    await dispatcher.start()
    await decide(id, 'approve', 'approved')
    await decide(id, 'sign-off', 'approved')
    await reaches(id, 'done')
    expect(started).toEqual(['build', 'ship'])
    await expect.poll(() => cleaned).toEqual(['ship'])
  })

  it('needs its owner when rejected, and starts nothing', async () => {
    await saveFlow(person('approve'), agent('build'))
    const id = await createTicket()
    await dispatcher.start()
    await decide(id, 'approve', 'rejected')
    await reaches(id, 'needs-owner')
    await dispatcher.stop()
    expect((await context.tickets.get(owner, id)).status).toBe('needs-owner')
    expect(started).toEqual([])
  })

  it.each(['before', 'after'])(
    'resumes at the step it waited at, approved %s the restart, and asks once',
    async (when) => {
      await saveFlow(agent('build'), person('approve'), agent('ship'), person('sign-off'))
      const id = await createTicket()
      await dispatcher.start()
      await decide(id, 'approve', 'approved')
      await waitsAt(id, 'sign-off')
      await dispatcher.stop()
      if (when === 'before') {
        await decide(id, 'sign-off', 'approved')
        await restart()
      } else {
        await restart()
        await decide(id, 'sign-off', 'approved')
      }
      await reaches(id, 'done')
      expect(started).toEqual(['build', 'ship'])
      expect(await asked(id)).toEqual(['approve approved', 'sign-off approved'])
      await expect.poll(() => cleaned).toContain('ship')
    }
  )

  it('keeps an approval given just before a crash, when it takes the last agent back', async () => {
    await saveFlow(agent('build'), person('approve'), agent('ship'))
    const id = await createTicket()
    const claim = (await context.claims.claim(engine, id, 'host'))!
    const { id: approval } = await context.approvals.request(engine, id, 'approve', 'owner')
    await context.approvals.decide(owner, approval, 'approved')
    const { version } = await context.tickets.get(engine, id)
    await context.tickets.update(engine, id, version, { status: 'running', reason: '' })
    await context.db.query('UPDATE claims SET expires_at = $2 WHERE ticket_id = $1', [
      claim.ticketId,
      new Date(START - 1)
    ])
    context.runner.adopt = async ({ step }) =>
      step.name === 'build' ? { id: 'build', ticketId: id, workspacePath: null } : null

    await dispatcher.adopt(await context.tickets.get(engine, id))
    await reaches(id, 'done')
    expect(started).toEqual(['ship'])
    expect(await asked(id)).toEqual(['approve approved'])
  })

  it('never counts an approval from an earlier run, even across a restart', async () => {
    await saveFlow(person('approve'), agent('build'), person('sign-off'), agent('ship'))
    context.runner.outcome = async ({ id }) =>
      id === 'ship' ? { kind: 'crash', cost: 0, reason: 'broke' } : outcome
    const id = await createTicket()
    await dispatcher.start()
    await decide(id, 'approve', 'approved')
    await decide(id, 'sign-off', 'approved')
    await reaches(id, 'needs-owner')
    await expect.poll(() => dispatcher.isRunning(id)).toBe(false)

    await move(id, 'open')
    await waitsAt(id, 'approve')
    await dispatcher.stop()
    await restart()
    await decide(id, 'approve', 'approved')
    await waitsAt(id, 'sign-off')
    expect(started).toEqual(['build', 'ship', 'build'])
  })

  it('asks again when a person moves a failed ticket back to needs-approval', async () => {
    await saveFlow(person('approve'), agent('build'))
    outcome = { kind: 'crash', cost: 0, reason: 'broke' }
    const id = await createTicket()
    await dispatcher.start()
    await decide(id, 'approve', 'approved')
    await reaches(id, 'needs-owner')
    await expect.poll(() => dispatcher.isRunning(id)).toBe(false)
    await move(id, 'needs-approval')
    await waitsAt(id, 'approve')
    expect(started).toEqual(['build'])
  })

  it('starts no agent on a step that was the owner’s when the ticket stopped there', async () => {
    await saveFlow(agent('build'), person('merge'))
    const id = await createTicket()
    await dispatcher.start()
    await waitsAt(id, 'merge')
    await dispatcher.stop()
    await saveFlow(agent('build'), agent('merge'))
    await restart()
    await reaches(id, 'needs-owner')
    expect(started).toEqual(['build'])
  })
})
