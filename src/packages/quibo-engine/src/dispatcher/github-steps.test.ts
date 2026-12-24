import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApprovalService } from '../approvals'
import { createClaimService } from '../claims'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type PullRequestReview,
  type RunRequest,
  type TicketFacts,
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
import { NO_FACTS, saveFacts } from '../tickets/ticket-facts'
import { createWorkflowService } from '../workflows'
import type { ReviewerMessages } from '../reconciler/reviewer-messages'
import { createDispatcher } from '.'

const MINUTE_MS = 60_000
const URL = 'https://github.com/acme/widgets/pull/7'
const TESTED = 'a'.repeat(40)
/** The engine merged the base branch in after the test. */
const DELIVERED = 'b'.repeat(40)
const LATER = 'c'.repeat(40)
const GREEN: PullRequestReview = {
  checks: 2,
  running: false,
  failed: [],
  conflicting: false,
  changes: [],
  threads: { open: 0, first: [] }
}
const RUNNING = { ...GREEN, running: true }

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: 'owner', machineId: 'host', role: 'owner' }
const step = (name: string, more: Partial<WorkflowStep> = {}): WorkflowStep => ({
  name,
  needsApproval: more.kind === 'person',
  kind: 'agent',
  ...more
})
const FLOW = [
  step('build'),
  step('test', { verdict: true, returnsTo: 'build' }),
  step('review', { kind: 'check', returnsTo: 'build' }),
  step('merge', { kind: 'person', passesOn: 'merge' }),
  step('deploy', { kind: 'person', requires: 'merge' })
]

describe.skipIf(!process.env[TEST_DSN_ENV])('steps that follow GitHub', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let dispatcher: ReturnType<typeof createDispatcher>
  let now: number
  let requests: RunRequest[]
  /** How often the run read the stored facts. */
  let looks: number
  /** What the engine wrote on GitHub. */
  let written: string[]
  let summaryOf: (step: string) => string

  beforeEach(async () => {
    now = Date.parse('2026-01-01T12:00:00Z')
    requests = []
    looks = 0
    written = []
    summaryOf = () => 'Done'
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await startNewTickets(temp.db)
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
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
      minFreeMemoryBytes: 0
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
    const db = createDatabase(context)
    context.db = {
      ...db,
      query: (sql, params) => {
        looks += sql.includes('f.head_sha') ? 1 : 0
        return db.query(sql, params)
      }
    }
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
      // Every test passes; the line is the one its prompt asks for.
      outcome: async () => {
        const asked = /^VERDICT \w+: PASS$/m.exec(requests.at(-1)?.sections?.join('\n') ?? '')
        const summary = asked?.[0] ?? summaryOf(requests.at(-1)?.step.name ?? '')
        return { kind: 'done', cost: 0, summary, commit: TESTED, delivered: DELIVERED }
      },
      state: async () => 'dead',
      sessions: async () => [],
      stop: async () => {},
      cleanup: async () => null
    }
    dispatcher = createDispatcher(context, messages)
  })

  const messages: ReviewerMessages = {
    comment: async (_pull, body) => written.push(body) > 0,
    answerThread: async (_pull, { id }, body) => written.push(`${id}: ${body}`) > 0
  }

  afterEach(async () => {
    await dispatcher.stop()
    await context.db.close()
    await temp.drop()
  })

  const begin = async (steps = FLOW) => {
    await context.workflows.save(owner, {
      name: 'flow',
      steps,
      runner: { kind: 'any' },
      requiredSecrets: []
    })
    const ticket = { projectId: 'p', title: 'T', workflowName: 'flow' }
    const { id } = await context.tickets.create(owner, ticket)
    await dispatcher.start()
    return id
  }
  const restart = async () => {
    await dispatcher.stop()
    dispatcher = createDispatcher(context, messages)
    await dispatcher.start()
  }
  const agents = () => requests.map((request) => request.step.name)
  const reads = async (id: string) => {
    const { status, reason } = await context.tickets.get(owner, id)
    return `${status}: ${reason}`
  }
  const shows = (id: string, status: TicketStatus, reason = '') =>
    expect.poll(() => reads(id), { timeout: 5_000 }).toMatch(new RegExp(`^${status}: .*${reason}`))
  /** The first look may have begun before the last change. */
  const looksAgain = () => {
    const before = looks
    return expect.poll(() => looks, { timeout: 5_000 }).toBeGreaterThan(before + 2)
  }
  const pendingAt = async (id: string, name: string) => {
    const find = async () =>
      (await context.approvals.list(owner, id)).find(
        (approval) => approval.step === name && approval.decision === 'pending'
      )?.id
    await expect.poll(find, { timeout: 5_000 }).toBeDefined()
    return (await find())!
  }

  let head: string | null = null
  let headSeenAt: string | null = null
  /** What the reconciler stores two minutes later: a pull request, or none. */
  const github = async (
    id: string,
    commit: string | null,
    more: Partial<TicketFacts> = {},
    review = GREEN
  ) => {
    now += MINUTE_MS
    if (commit !== head) {
      head = commit
      headSeenAt = new Date(now).toISOString()
    }
    now += MINUTE_MS + 1
    const pull = { prNumber: 7, prUrl: URL, prState: 'open' as const, branch: 'b' }
    const facts = { ...NO_FACTS, ...(commit ? pull : {}), checkedAt: new Date(now).toISOString() }
    await context.db.transaction((tx) =>
      saveFacts(tx, id, { ...facts, ...more }, { head, headSeenAt, review: commit ? review : null })
    )
  }
  const merged = () => ({ prState: 'merged' as const, mergedAt: new Date(now).toISOString() })
  const textsOf = async (id: string) =>
    (await context.tickets.history(owner, id)).map(({ data }) => String(data.text ?? ''))

  beforeEach(() => {
    head = null
    headSeenAt = null
  })

  it('returns what GitHub found, passes on the merge alone, and is done after the deploy', async () => {
    const id = await begin()
    await shows(id, 'waiting')
    await github(
      id,
      DELIVERED,
      {},
      {
        ...GREEN,
        failed: ['unit'],
        changes: [{ id: 'r1', author: 'reviewer', body: 'Use the other colour' }]
      }
    )
    await expect.poll(agents, { timeout: 5_000 }).toEqual(['build', 'test', 'build', 'test'])
    const note = requests[2].sections?.join('\n')
    expect(note).toContain('Use the other colour')
    expect(note).toContain('unit')

    await shows(id, 'waiting')
    await github(id, DELIVERED)
    await shows(id, 'needs-approval', `CI is green on commit bbbbbbbbbbbb.*aaaaaaaaaaaa.*${URL}`)
    expect(await context.approvals.list(owner, id)).toEqual([])
    const asked = await context.approvals.request(engine, id, 'merge', 'owner')
    await expect(context.approvals.decide(owner, asked.id, 'approved')).rejects.toThrow(
      'merged on GitHub'
    )

    await github(id, DELIVERED, merged())
    await context.approvals.decide(owner, await pendingAt(id, 'deploy'), 'approved')
    await shows(id, 'done')
    expect(agents()).toEqual(['build', 'test', 'build', 'test'])
  })

  it.each(['review', 'merge'])(
    'tests a later commit once from %s when its CI has finished, and counts no return',
    async (from) => {
      const id = await begin()
      await shows(id, 'waiting')
      await github(id, DELIVERED, {}, from === 'review' ? RUNNING : GREEN)
      await (from === 'review' ? looksAgain() : shows(id, 'needs-approval'))
      await github(id, LATER, {}, RUNNING)
      await looksAgain()
      expect(agents()).toEqual(['build', 'test'])

      await github(id, LATER)
      await expect.poll(agents, { timeout: 5_000 }).toEqual(['build', 'test', 'test'])
      await shows(id, 'waiting')
      const [position] = await context.db.query('SELECT returns, round FROM ticket_positions')
      expect(position).toEqual({ returns: 0, round: 2 })
    }
  )

  it('decides nothing without an answer from GitHub, also after a restart', async () => {
    const id = await begin()
    await shows(id, 'waiting')
    await restart()
    await shows(id, 'waiting')
    const { version } = await context.tickets.get(owner, id)
    await looksAgain()
    expect((await context.tickets.get(owner, id)).version).toBe(version)
    // Days pass; what was read before the ticket got here says nothing.
    await dispatcher.stop()
    await github(id, DELIVERED)
    now += 3 * 24 * 60 * MINUTE_MS
    await restart()
    await shows(id, 'waiting', 'GitHub has not answered')
    expect(await dispatcher.isRunning(id)).toBe(true)

    await github(id, DELIVERED)
    await shows(id, 'needs-approval', 'merge of pull request #7')
    await restart()
    await github(id, DELIVERED, merged())
    await pendingAt(id, 'deploy')
    expect(agents()).toEqual(['build', 'test'])
  })

  it('asks the owner about a result without a pull request, and skips the deploy', async () => {
    const id = await begin()
    await shows(id, 'waiting')
    await looksAgain()
    expect(await context.approvals.list(owner, id)).toEqual([])
    await github(id, null)
    // The merge step needs an answer of its own.
    await expect.poll(async () => (await textsOf(id)).join('\n')).toContain('Skipped review')
    await github(id, null)
    await context.approvals.decide(owner, await pendingAt(id, 'merge'), 'approved')
    await shows(id, 'done')
    expect((await textsOf(id)).filter((text) => text.startsWith('Skipped'))).toEqual([
      'Skipped review: the ticket has no pull request',
      'Skipped deploy: there was no merge'
    ])
  })

  it('goes on after an early merge, which does not pass the round after a reopen', async () => {
    const id = await begin()
    await shows(id, 'waiting')
    const early = merged()
    await github(id, DELIVERED, early, RUNNING)
    await context.approvals.decide(owner, await pendingAt(id, 'deploy'), 'approved')
    await shows(id, 'done')

    const { version } = await context.tickets.get(owner, id)
    await context.tickets.update(owner, id, version, { status: 'open' })
    await expect.poll(() => agents().length, { timeout: 5_000 }).toBe(4)
    await shows(id, 'waiting')
    await github(id, DELIVERED, early)
    await looksAgain()
    await github(id, DELIVERED, early)
    await pendingAt(id, 'merge')
    expect((await context.approvals.list(owner, id)).map((approval) => approval.step)).toEqual([
      'deploy',
      'merge'
    ])
  })

  const REVIEWED = FLOW.map((each) =>
    each.kind === 'check'
      ? { ...each, reviewer: { login: 'reviewbot', ask: '@reviewbot review', waitMinutes: 5 } }
      : each
  )

  it('asks the reviewer once per commit, then the owner, and passes only on a review', async () => {
    const id = await begin(REVIEWED)
    await shows(id, 'waiting')
    await github(id, DELIVERED)
    await shows(id, 'waiting', 'reviewbot to review the last commit')
    expect(written).toEqual([])

    now += 5 * MINUTE_MS
    await github(id, DELIVERED)
    await expect.poll(() => written, { timeout: 5_000 }).toEqual(['@reviewbot review'])
    await restart()
    await looksAgain()
    await github(id, DELIVERED)
    await shows(id, 'waiting', 'asked at')
    expect(written).toHaveLength(1)

    now += 5 * MINUTE_MS
    await github(id, DELIVERED)
    await shows(id, 'needs-owner', 'did not review')
    const { version } = await context.tickets.get(owner, id)
    await context.tickets.update(owner, id, version, { status: 'open' })
    await shows(id, 'waiting')
    await github(id, DELIVERED)
    await expect.poll(() => written.length, { timeout: 5_000 }).toBe(2)

    await github(id, DELIVERED, {}, { ...GREEN, reviewed: ['reviewbot'] })
    await shows(id, 'needs-approval', 'merge of pull request #7')
    expect(agents()).toEqual(['build', 'test'])
  })

  it("posts the agent's answers in the bot's threads and leaves a person's alone", async () => {
    summaryOf = () => 'Fixed.\nTHREAD T1: Renamed it.\nTHREAD T2: Not mine.'
    const id = await begin(REVIEWED)
    await shows(id, 'waiting')
    const bot = { id: 'T1', bot: true, author: 'reviewbot', path: 'a.ts', body: 'Bad name' }
    const person = { id: 'T2', bot: false, author: 'someone', path: 'a.ts', body: 'Why?' }
    const reviewed = ['reviewbot']
    const threads = { open: 2, first: [bot, person] }
    await github(id, DELIVERED, {}, { ...GREEN, reviewed, threads })
    await expect.poll(agents, { timeout: 5_000 }).toEqual(['build', 'test', 'build', 'test'])
    const asked = requests[2].sections?.join('\n')
    expect(asked).toContain('opened these threads: T1.')
    expect(written).toEqual([])

    await shows(id, 'waiting')
    await github(id, DELIVERED, {}, { ...GREEN, reviewed, threads: { open: 1, first: [bot] } })
    await expect.poll(() => written, { timeout: 5_000 }).toEqual(['T1: Renamed it.'])
    await github(id, DELIVERED, {}, { ...GREEN, reviewed })
    await shows(id, 'needs-approval', 'merge of pull request #7')
    expect(written).toHaveLength(1)
  })
})
