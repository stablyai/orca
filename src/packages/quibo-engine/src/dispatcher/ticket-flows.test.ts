import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApprovalService } from '../approvals'
import { createClaimService } from '../claims'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type PullRequest,
  type RunRequest
} from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createMachineService } from '../machines'
import { createReconciler } from '../reconciler'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { NO_FACTS } from '../tickets/ticket-facts'
import { createWorkflowService } from '../workflows'
import { createDispatcher } from '.'

const DEFINITIONS = join(__dirname, '__fixtures__/ticket-flows')
const COMMIT = 'a'.repeat(40)
const MINUTE_MS = 60_000
const PERSON_OR_GITHUB = ['approve-spec', 'approve-brief', 'review', 'merge', 'deploy']

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: 'owner', machineId: 'host', role: 'owner' }
const member: Actor = { kind: 'person', memberId: 'member', machineId: null, role: 'member' }

type Pull = { state: PullRequest['state']; failed: string[]; mergedAt: string | null }

/** From the definition files to done, with the real dispatcher, reconciler and database. */
describe.skipIf(!process.env[TEST_DSN_ENV])('feature, bugfix and chore flows', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let dispatcher: ReturnType<typeof createDispatcher>
  let reconciler: ReturnType<typeof createReconciler>
  let now: number
  let requests: RunRequest[]
  let verdicts: ('PASS' | 'FAIL')[]
  let pull: Pull | null

  beforeEach(async () => {
    now = Date.parse('2026-01-01T12:00:00Z')
    requests = []
    verdicts = []
    pull = null
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await startNewTickets(temp.db)
    await temp.db.query(
      `INSERT INTO members (id, name, role)
       VALUES ('owner', 'Owner', 'owner'), ('member', 'Member', 'member')`
    )
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, $1)`,
      [new Date(now)]
    )
    await temp.db.query(`INSERT INTO projects (id, name, repo) VALUES ('p', 'P', '/repo')`)
    const dispatch = {
      machineId: 'host',
      intervalMs: 20,
      minFreeDiskBytes: 0,
      minFreeMemoryBytes: 0,
      routing: { orgConfig: { org: DEFINITIONS } }
    }
    const partial = {
      config: {
        dsn: temp.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake' as const,
        options: { dispatcher: dispatch }
      },
      clock: { now: () => new Date(now++) },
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
    context.runner = {
      start: async (request) => {
        requests.push(request)
        return { id: request.step.name, ticketId: request.ticket.id, workspacePath: null }
      },
      outcome: async () => {
        const { step, sections = [] } = requests.at(-1)!
        const said = step.verdict ? (verdicts.shift() ?? 'PASS') : null
        const line = said && new RegExp(`^VERDICT \\w+: ${said}$`, 'm').exec(sections.join('\n'))
        const summary = line ? `Checked it\n${line[0]}` : 'Done'
        return { kind: 'done', cost: 0, summary, commit: COMMIT, delivered: COMMIT }
      },
      state: async () => 'dead',
      sessions: async () => [],
      stop: async () => {},
      cleanup: async () => null
    }
    reconciler = createReconciler(context, {
      pullRequests: {
        find: async () =>
          pull
            ? [{ number: 7, state: pull.state, closedAt: pull.mergedAt, supersededBy: null }]
            : [],
        facts: async () => ({
          ...NO_FACTS,
          prNumber: 7,
          prUrl: 'https://github.com/acme/widgets/pull/7',
          prState: pull!.state,
          mergedAt: pull!.mergedAt,
          head: COMMIT,
          review: {
            checks: 1,
            running: false,
            failed: pull!.failed,
            conflicting: false,
            changes: [],
            threads: { open: 0, first: [] }
          }
        }),
        reverts: async () => new Map(),
        mergedChange: async () => null
      }
    })
    dispatcher = createDispatcher(context)
    await dispatcher.start()
  })

  afterEach(async () => {
    await dispatcher.stop()
    await context.db.close()
    await temp.drop()
  })

  const create = async (type: string) =>
    (await context.tickets.create(owner, { projectId: 'p', title: 'T', body: `Type: ${type}` })).id
  const agents = () => requests.map(({ step }) => step.name)
  const stepOf = async (id: string) => {
    const [row] = await context.db.query<{ step: string | null }>(
      'SELECT step FROM ticket_positions WHERE ticket_id = $1',
      [id]
    )
    return row?.step
  }
  const isAt = (id: string, step: string | null) =>
    expect.poll(() => stepOf(id), { timeout: 5_000 }).toBe(step)
  /** Two looks, as far apart as the reconciler takes them: a commit is not judged on the first. */
  const githubSays = async (id: string, next: Pull | null) => {
    pull = next
    for (let look = 0; look < 2; look += 1) {
      now += 3 * MINUTE_MS
      // The run's heartbeat goes by real time, which this clock leaves behind.
      await context.claims.renew(engine, (await context.claims.get(engine, id))!)
      await reconciler.run(owner)
    }
  }
  const open = (failed: string[] = []): Pull => ({ state: 'open', failed, mergedAt: null })
  const merge = (id: string) =>
    githubSays(id, { state: 'merged', failed: [], mergedAt: new Date(now).toISOString() })
  const pending = async (id: string, step: string) =>
    (await context.approvals.list(owner, id)).find(
      (approval) => approval.step === step && approval.decision === 'pending'
    )?.id
  const decide = async (id: string, step: string, decision: 'approved' | 'rejected', note = '') => {
    await expect.poll(() => pending(id, step), { timeout: 5_000 }).toBeDefined()
    const asked = (await pending(id, step))!
    await expect(context.approvals.decide(member, asked, 'approved')).rejects.toThrow()
    const before = agents()
    await dispatcher.stop()
    dispatcher = createDispatcher(context)
    await dispatcher.start()
    expect(await stepOf(id)).toBe(step)
    expect(agents()).toEqual(before)
    await context.approvals.decide(owner, asked, decision, note || undefined)
  }
  const isDone = async (id: string) => {
    await expect
      .poll(async () => (await context.tickets.get(owner, id)).status, { timeout: 5_000 })
      .toBe('done')
    expect(agents().filter((name) => PERSON_OR_GITHUB.includes(name))).toEqual([])
    expect(requests.every(({ step }) => step.instructions)).toBe(true)
  }

  it('takes a feature through a rejected spec, a failed test and failed checks to its deploy', async () => {
    verdicts = ['FAIL', 'PASS', 'PASS']
    const id = await create('feature')
    await decide(id, 'approve-spec', 'rejected', 'Name the edge cases')
    await expect.poll(agents, { timeout: 5_000 }).toEqual(['spec', 'spec'])
    expect(requests[1].sections?.join('\n')).toContain('Name the edge cases')
    await decide(id, 'approve-spec', 'approved')

    await isAt(id, 'review')
    const tested = ['spec', 'spec', 'implementation', 'verification', 'implementation']
    expect(agents()).toEqual([...tested, 'verification'])
    await githubSays(id, open(['unit']))
    await expect.poll(() => agents().length, { timeout: 5_000 }).toBe(8)
    await isAt(id, 'review')
    await githubSays(id, open())
    await isAt(id, 'merge')
    expect(await context.approvals.list(owner, id)).toHaveLength(2)

    await merge(id)
    await isAt(id, 'deploy')
    expect((await context.tickets.get(owner, id)).status).not.toBe('done')
    await decide(id, 'deploy', 'approved')
    await isDone(id)
  })

  it("gives the next agent a person's answer after the question it answers", async () => {
    const { outcome } = context.runner
    context.runner.outcome = async () => ({
      kind: 'blocked',
      cost: 0,
      reason: 'needs input',
      question: 'Which key?'
    })
    const id = await create('bugfix')
    await expect
      .poll(async () => (await context.tickets.get(owner, id)).status, { timeout: 5_000 })
      .toBe('needs-owner')
    expect(requests[0].sections?.join('\n') ?? '').not.toContain('A person wrote')

    context.runner.outcome = outcome
    await context.tickets.comment(owner, id, 'Use the new one')
    await dispatcher.launch(owner, id)
    await isAt(id, 'review')
    const prompt = requests[1].sections!.join('\n')
    expect(requests[1].step.name).toBe('implementation')
    expect(prompt).toMatch(/Quibo wrote:\n[^]*Which key\?[^]*A person wrote:\nUse the new one\n/)
  })

  it('takes a bugfix to its deploy', async () => {
    const id = await create('bugfix')
    await isAt(id, 'review')
    await githubSays(id, open())
    await isAt(id, 'merge')
    await merge(id)
    await decide(id, 'deploy', 'approved')
    await isDone(id)
    expect(agents()).toEqual(['implementation', 'verification'])
  })

  it('starts a chore only once its brief is approved, and closes it on the merge', async () => {
    const id = await create('chore')
    await isAt(id, 'approve-brief')
    await decide(id, 'approve-brief', 'approved')
    await isAt(id, 'review')
    await githubSays(id, open())
    await isAt(id, 'merge')
    await merge(id)
    await isDone(id)
    expect(agents()).toEqual(['implementation'])
  })

  it('asks the owner to approve a result that has no pull request, and waits for no deploy', async () => {
    const id = await create('bugfix')
    await isAt(id, 'review')
    await githubSays(id, null)
    await isAt(id, 'merge')
    await githubSays(id, null)
    await decide(id, 'merge', 'approved')
    // Restarted meanwhile, the engine first asks GitHub again.
    await githubSays(id, null)
    await isDone(id)
  })
})
