import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApprovalService } from '../approvals'
import { createClaimService } from '../claims'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type RunRequest,
  type RunSession,
  type WorkflowStep
} from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createMachineService } from '../machines'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { createDispatcher } from '.'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const agent = (name: string): WorkflowStep => ({ name, needsApproval: false, kind: 'agent' })
const person = (name: string): WorkflowStep => ({ name, needsApproval: true, kind: 'person' })

describe.skipIf(!process.env[TEST_DSN_ENV])('a person gate while run agents is off', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let dispatcher: ReturnType<typeof createDispatcher>
  let started: string[]

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await startNewTickets(temp.db)
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('host', 'owner', 'Host', 'computer', true)`
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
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
      clock: { now: () => new Date() },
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
    const sessions: RunSession[] = []
    context.runner = {
      start: async (request: RunRequest) => {
        started.push(request.step.name)
        const session = { id: request.step.name, ticketId: request.ticket.id, workspacePath: null }
        sessions.push(session)
        return session
      },
      outcome: async () => ({ kind: 'done', cost: 0, summary: '' }),
      state: async () => 'dead',
      sessions: async () => sessions,
      stop: async () => {},
      cleanup: async () => null
    }
    dispatcher = createDispatcher(context)
  })

  afterEach(async () => {
    await dispatcher.stop()
    await context.db.close()
    await temp.drop()
  })

  const setRunAgents = (on: boolean) =>
    context.db.query('UPDATE machines SET run_agents = $1 WHERE id = $2', [on, 'host'])
  const liveClaims = async () =>
    (await context.db.query('SELECT 1 FROM claims WHERE expires_at > now()')).length
  const status = async (id: string) => (await context.tickets.get(owner, id)).status

  it('lets go of its claim, stays parked until decided, and goes on once run agents is on', async () => {
    await context.workflows.save(owner, {
      name: 'flow',
      steps: [agent('spec'), person('approve-spec'), agent('build')],
      runner: { kind: 'any' },
      requiredSecrets: []
    })
    const id = (
      await context.tickets.create(owner, { projectId: 'p', title: 'T', workflowName: 'flow' })
    ).id
    await dispatcher.start()
    await expect.poll(() => status(id), { timeout: 5_000 }).toBe('needs-approval')
    expect(await liveClaims()).toBe(1)

    await setRunAgents(false)
    await expect.poll(liveClaims, { timeout: 5_000 }).toBe(0)
    expect(await status(id)).toBe('needs-approval')
    const pending = (await context.approvals.list(owner, id)).find(
      (approval) => approval.decision === 'pending'
    )!
    expect(pending.step).toBe('approve-spec')

    // Still undecided: nothing claims it again while run agents is off.
    // ast-grep-ignore: test-no-real-time-wait -- proving nothing gets claimed has no condition to wait on
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await liveClaims()).toBe(0)
    expect(await status(id)).toBe('needs-approval')

    await context.approvals.decide(owner, pending.id, 'approved')
    // ast-grep-ignore: test-no-real-time-wait -- proving nothing starts while run agents is off
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(started).toEqual(['spec'])

    await setRunAgents(true)
    await expect.poll(() => status(id), { timeout: 5_000 }).toBe('done')
    expect(started).toEqual(['spec', 'build'])
    expect(
      (await context.approvals.list(owner, id)).map(({ step, decision }) => `${step} ${decision}`)
    ).toEqual(['approve-spec approved'])
  })
})
