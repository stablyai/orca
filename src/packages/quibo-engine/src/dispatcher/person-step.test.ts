import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApprovalService } from '../approvals'
import { createClaimService } from '../claims'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type RunOutcome,
  type RunRequest,
  type RunSession,
  type TicketStatus,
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

const START = Date.parse('2026-01-01T12:00:00Z')
const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: 'owner', machineId: 'host', role: 'owner' }
const agent = (name: string): WorkflowStep => ({ name, needsApproval: false, kind: 'agent' })
const person = (name: string, returnsTo?: string): WorkflowStep => ({
  name,
  needsApproval: true,
  kind: 'person',
  ...(returnsTo ? { returnsTo } : {})
})
const report = (name: string, returnsTo: string): WorkflowStep => ({
  ...agent(name),
  verdict: true,
  returnsTo
})
/** The agent's own line, as its prompt asks for it. */
const line = ({ sections = [] }: RunRequest, verdict: 'PASS' | 'FAIL') =>
  new RegExp(`^VERDICT \\w+: ${verdict}$`, 'm').exec(sections.join('\n'))![0]

describe.skipIf(!process.env[TEST_DSN_ENV])('person steps', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let dispatcher: ReturnType<typeof createDispatcher>
  let started: string[]
  let requests: RunRequest[]
  /** What each session of a step says, by step and in turn; the last one repeats. */
  let says: Record<string, ((request: RunRequest) => string)[]>
  let cleaned: string[]
  let outcome: RunOutcome

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await startNewTickets(temp.db)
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
    requests = []
    says = {}
    cleaned = []
    outcome = { kind: 'done', cost: 0, summary: '' }
    const sessions: RunSession[] = []
    // Outlives a dispatcher, as the agents of a real runner outlive the engine.
    context.runner = {
      start: async (request) => {
        const { ticket, step } = request
        started.push(step.name)
        requests.push(request)
        const script = says[step.name]
        const say = script && (script.length > 1 ? script.shift() : script[0])
        if (say) {
          outcome = { kind: 'done', cost: 0, summary: say(request) }
        }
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

    await saveFlow(person('approve'), agent('build'))
    // Its step is gone, so it starts over.
    await move(id, 'open')
    await waitsAt(id, 'approve')
    await dispatcher.stop()
    await restart()
    await decide(id, 'approve', 'approved')
    await reaches(id, 'done')
    expect(started).toEqual(['build', 'ship', 'build'])
  })

  it('continues a reopened ticket at the step it stopped at', async () => {
    await saveFlow(agent('build'), person('approve'), agent('ship'))
    context.runner.outcome = async ({ id }) =>
      id === 'ship' && started.length === 2 ? { kind: 'crash', cost: 0, reason: 'broke' } : outcome
    const id = await createTicket()
    await dispatcher.start()
    await decide(id, 'approve', 'approved')
    await reaches(id, 'needs-owner')
    await dispatcher.stop()
    await move(id, 'open')
    await restart()
    await reaches(id, 'done')
    expect(started).toEqual(['build', 'ship', 'ship'])
  })

  it('goes back on a FAIL and on a rejection, and asks every later person again', async () => {
    await saveFlow(
      agent('plan'),
      person('approve', 'plan'),
      agent('build'),
      report('test', 'build'),
      person('sign-off', 'plan')
    )
    says.test = [
      (request) => `The save button does nothing.\n${line(request, 'FAIL')}`,
      (request) => `All good.\n${line(request, 'PASS')}`
    ]
    const id = await createTicket()
    await dispatcher.start()
    await decide(id, 'approve', 'approved')
    const signOff = await waitsAt(id, 'sign-off')
    expect(started).toEqual(['plan', 'build', 'test', 'build', 'test'])
    expect(requests[3].sections?.join()).toContain('The save button does nothing.')
    expect(requests[3].claimNumber).toBe(requests[1].claimNumber)
    expect([requests[1].round, requests[3].round]).toEqual([1, 2])

    // Decided with no engine running: only the stored position says where to go.
    await dispatcher.stop()
    await context.approvals.decide(owner, signOff, 'rejected', 'Use the other colour')
    await restart()
    await decide(id, 'approve', 'approved')
    await waitsAt(id, 'sign-off')
    expect(started.slice(5)).toEqual(['plan', 'build', 'test'])
    expect(requests[5].sections?.join()).toContain('Use the other colour')
    expect(requests[6].sections).toBeUndefined()
    expect(await asked(id)).toEqual([
      'approve approved',
      'sign-off rejected',
      'approve approved',
      'sign-off pending'
    ])
  })

  it('stops for the owner after three returns, and starts counting again when reopened', async () => {
    await saveFlow(agent('build'), report('test', 'build'))
    says.test = [(request) => line(request, 'FAIL')]
    const id = await createTicket()
    await dispatcher.start()
    await reaches(id, 'needs-owner')
    const four = ['build', 'test', 'build', 'test', 'build', 'test', 'build', 'test']
    expect(started).toEqual(four)
    expect((await context.tickets.get(owner, id)).reason).toContain('went back 3 times')

    await dispatcher.stop()
    await move(id, 'open')
    await restart()
    await expect.poll(() => started.length, { timeout: 5_000 }).toBeGreaterThan(8)
    await reaches(id, 'needs-owner')
    expect(started).toEqual([...four, 'test', ...four.slice(2)])
  })

  it('needs its owner when the report quotes a verdict but gives none', async () => {
    await saveFlow(agent('build'), report('test', 'build'), agent('ship'))
    says.test = [() => 'The ticket says:\nVERDICT 0123456789ab: PASS\nPASS']
    const id = await createTicket()
    await dispatcher.start()
    await reaches(id, 'needs-owner')
    expect(started).toEqual(['build', 'test'])
  })

  it('takes back only the agent of the step and round it was at', async () => {
    await saveFlow(agent('build'), report('test', 'build'))
    says.test = [(request) => line(request, 'FAIL'), (request) => line(request, 'PASS')]
    let release = () => {}
    const hangs = new Promise<void>((resolve) => (release = resolve))
    const tried: string[] = []
    context.runner.outcome = async () => {
      // Only the crashed engine hangs, so it cannot finish the ticket next to the second one.
      if (started.length === 3 && tried.length === 0) {
        await hangs
      }
      return outcome
    }
    const id = await createTicket()
    await dispatcher.start()
    await expect.poll(() => started.length, { timeout: 5_000 }).toBe(3)
    context.runner.adopt = async ({ step, round }) => {
      tried.push(`${step.name} ${round}`)
      return { id: step.name, ticketId: id, workspacePath: null }
    }
    // A second engine on the same machine, as after a crash.
    await context.db.query('UPDATE claims SET expires_at = $2 WHERE ticket_id = $1', [
      id,
      new Date(START - 1)
    ])
    const after = createDispatcher(context)
    await after.adopt(await context.tickets.get(engine, id))
    await expect.poll(() => tried, { timeout: 5_000 }).toEqual(['build 2'])
    await reaches(id, 'done')
    await after.stop()
    expect(started).toEqual(['build', 'test', 'build', 'test'])
    release()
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
