import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAIM_HEARTBEAT_MS,
  TEST_DSN_ENV,
  type Actor,
  type Approval,
  type EngineContext,
  type RunOutcome,
  type TicketStatus
} from '../contracts'
import { createApprovalService } from '../approvals'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createClaimService } from '../claims'
import { createMachineService } from '../machines'
import { createFakeRunner } from '../runner/fake'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { createDispatcher } from '.'

const NOW = new Date('2026-01-01T12:00:00Z')
const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('dispatcher', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let dispatcher: ReturnType<typeof createDispatcher>
  let started: number
  let finishRun: (outcome: RunOutcome) => void

  let hostOptions: Record<string, string | number | object>

  beforeEach(async () => {
    hostOptions = {
      machineId: 'host',
      intervalMs: 20,
      minFreeDiskBytes: 0,
      minFreeMemoryBytes: 0
    }
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await startNewTickets(temp.db)
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, $1)`,
      [NOW]
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)

    const config = {
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake' as const,
      options: { dispatcher: hostOptions }
    }
    // Approvals and budget are stubbed: these cases only need them to stay out of the way.
    const partial = {
      config,
      clock: { now: () => NOW },
      approvals: { list: async (): Promise<Approval[]> => [] },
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

    // The fake runner, with the outcome held open so a case decides when the agent ends.
    const runner = createFakeRunner(context)
    started = 0
    const outcome = new Promise<RunOutcome>((resolve) => {
      finishRun = resolve
    })
    context.runner = {
      ...runner,
      start: (request) => {
        started += 1
        return runner.start(request)
      },
      outcome: () => outcome
    }
    dispatcher = createDispatcher(context)
  })

  afterEach(async () => {
    finishRun({ kind: 'done', cost: 0, summary: '' })
    await dispatcher.stop()
    await context.db.close()
    await temp.drop()
  })

  const createTicket = (workflowName?: string) =>
    context.tickets.create(owner, { projectId: 'p', title: 'T', workflowName })

  const reaches = (ticketId: string, status: TicketStatus) =>
    expect
      .poll(async () => (await context.tickets.get(owner, ticketId)).status, { timeout: 5_000 })
      .toBe(status)

  it('routes a ticket with no workflow, then runs it through that workflow', async () => {
    const org = await mkdtemp(join(tmpdir(), 'dispatcher-org-'))
    try {
      await mkdir(join(org, 'workflows'))
      await mkdir(join(org, 'roles'))
      await writeFile(join(org, 'roles', 'worker.yaml'), 'role: worker\n')
      await writeFile(
        join(org, 'workflows', 'bugfix.yaml'),
        'name: bugfix\nsteps:\n  - { id: fix, role: worker }\n'
      )
      await writeFile(
        join(org, 'workflows', 'quick.yaml'),
        'name: quick\nsteps:\n  - { id: fix, role: worker }\n'
      )
      hostOptions.routing = {
        orgConfig: { org },
        router: { rules: [{ layer: 'org', sizes: ['small'], workflow: 'quick' }] }
      }
      finishRun({ kind: 'done', cost: 0, summary: '' })
      const ticket = await context.tickets.create(owner, {
        projectId: 'p',
        title: 'Crash on save'
      })
      const small = await context.tickets.create(owner, {
        projectId: 'p',
        title: 'Rename a label',
        body: 'Type: feature\nSize: small'
      })
      await dispatcher.start()
      await reaches(ticket.id, 'done')
      await reaches(small.id, 'done')
      expect((await context.tickets.get(owner, ticket.id)).workflowName).toBe('bugfix')
      expect((await context.tickets.get(owner, small.id)).workflowName).toBe('quick')
    } finally {
      await rm(org, { recursive: true, force: true })
    }
  })

  it('runs a named workflow by its newest files, and never by broken ones', async () => {
    const org = await mkdtemp(join(tmpdir(), 'dispatcher-org-'))
    const bugfix = (steps: string) =>
      writeFile(join(org, 'workflows', 'bugfix.yaml'), `name: bugfix\nsteps:\n${steps}`)
    const saved = async () => {
      const { steps, runner, requiredSecrets } = await context.workflows.get(owner, 'bugfix')
      return { steps: steps.map(({ name }) => name), runner, requiredSecrets }
    }
    try {
      await mkdir(join(org, 'workflows'))
      await mkdir(join(org, 'roles'))
      await writeFile(join(org, 'roles', 'worker.yaml'), 'role: worker\n')
      await bugfix('  - { id: fix, role: worker }\n')
      hostOptions.routing = { orgConfig: { org } }
      context.approvals = createApprovalService(context)
      finishRun({ kind: 'done', cost: 0, summary: '' })

      await dispatcher.start()
      expect((await saved()).steps).toEqual(['fix'])

      // Set in the app; the files cannot say it, so loading them must not undo it.
      const onlyHere = {
        runner: { kind: 'machine' as const, machineId: 'host' },
        requiredSecrets: []
      }
      const { steps } = await context.workflows.get(owner, 'bugfix')
      await context.workflows.save(owner, { name: 'bugfix', steps, ...onlyHere })
      await bugfix('  - { id: approve, kind: person }\n  - { id: fix, role: worker }\n')
      const gated = await createTicket('bugfix')
      await reaches(gated.id, 'needs-approval')
      expect(started).toBe(0)
      expect(await saved()).toEqual({ steps: ['approve', 'fix'], ...onlyHere })

      await bugfix('  - { id: fix, role: nobody }\n')
      const broken = await createTicket('bugfix')
      await reaches(broken.id, 'needs-owner')
      expect((await context.tickets.get(owner, broken.id)).reason).toContain('nobody')
      expect(started).toBe(0)
    } finally {
      await rm(org, { recursive: true, force: true })
    }
  })

  it('claims nothing while the machine is out of room, and resumes after', async () => {
    hostOptions.minFreeDiskBytes = Number.MAX_SAFE_INTEGER
    const ticket = await createTicket()
    await dispatcher.start()
    await expect
      .poll(async () => (await context.tickets.get(owner, ticket.id)).reason, {
        timeout: 5_000
      })
      .toBe('Host is blocked: low disk space')
    expect(started).toBe(0)

    hostOptions.minFreeDiskBytes = 0
    await reaches(ticket.id, 'running')
    await expect.poll(() => started).toBe(1)
  })

  it('reports its own maxConcurrent on the host machine, and a change to it', async () => {
    hostOptions.maxConcurrent = 3
    await dispatcher.start()
    const cap = async () => (await context.machines.get(owner, 'host')).maxConcurrent
    await expect.poll(cap, { timeout: 5_000 }).toBe(3)
    hostOptions.maxConcurrent = 5
    await expect.poll(cap, { timeout: 5_000 }).toBe(5)
  })

  it('pauses the machine at a usage limit and resumes once it resets', async () => {
    let now = NOW
    context.clock.now = () => now
    finishRun({
      kind: 'usage-limit',
      cost: 0,
      reason: 'limit reached',
      resetsAt: '2026-01-01T13:00:00.000Z'
    })
    const first = await createTicket()
    await dispatcher.start()
    await reaches(first.id, 'waiting')
    const second = await createTicket()
    await expect
      .poll(async () => (await context.tickets.get(owner, second.id)).reason, { timeout: 5_000 })
      .toContain('subscription usage limit until 2026-01-01T13:00:00.000Z')
    expect(started).toBe(1)

    context.runner.outcome = async () => ({ kind: 'done', cost: 0, summary: '' })
    now = new Date('2026-01-01T13:00:01.000Z')
    await reaches(first.id, 'done')
    await reaches(second.id, 'done')
  })

  it('posts the question of a run that needs input, and its first line as the reason', async () => {
    context.config.options.fakeRunner = {
      default: { outcome: 'blocked', message: 'Which region?\n- eu\n- us' }
    }
    context.runner = createFakeRunner(context)
    const ticket = await createTicket()
    await dispatcher.start()
    await reaches(ticket.id, 'needs-owner')
    expect((await context.tickets.get(owner, ticket.id)).reason).toBe('Which region?')
    const comments = await context.tickets.comments(owner, ticket.id)
    expect(comments.map(({ body }) => body)).toEqual([
      'The agent needs input:\n\nWhich region?\n- eu\n- us'
    ])
  })

  it('posts the last message and last 20 lines of a failed run, without secrets', async () => {
    const lines = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`)
    context.runner.tail = async () =>
      [...lines, 'REGION=eu-secret-place', `\u001b[31mghp_${'a'.repeat(36)}\u001b[0m`, ''].join(
        '\n'
      )
    finishRun({
      kind: 'crash',
      cost: 0,
      reason: 'exited early\nstack',
      message: 'Trying password=hunter2 now'
    })
    const ticket = await createTicket()
    await dispatcher.start()
    await reaches(ticket.id, 'needs-owner')
    expect((await context.tickets.get(owner, ticket.id)).reason).toBe('exited early')
    const comments = await context.tickets.comments(owner, ticket.id)
    expect(comments).toHaveLength(1)
    const [{ body }] = comments
    expect(body).toContain('Last agent message:\n\nTrying password=[redacted] now')
    expect(body).not.toContain('line 7\n')
    expect(body).toContain('Last output:\n\n    line 8\n')
    expect(body.endsWith('    line 25\n    REGION=[redacted]\n    [redacted]')).toBe(true)
  })

  it('explains a run that could not start', async () => {
    context.runner.start = async () => {
      throw new Error('no worktree\nfatal: detail')
    }
    const ticket = await createTicket()
    await dispatcher.start()
    await reaches(ticket.id, 'needs-owner')
    expect((await context.tickets.get(owner, ticket.id)).reason).toBe('The run failed: no worktree')
    const [comment] = await context.tickets.comments(owner, ticket.id)
    expect(comment.body).toBe('The run stopped: no worktree\nfatal: detail')
  })

  it('stops an agent whose claim was lost while it was launching', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { start } = context.runner
    const { renew } = context.claims
    let beat: Promise<unknown> | undefined
    context.claims.renew = (actor, claim) => {
      const sent = renew(actor, claim)
      beat = sent.catch(() => {})
      return sent
    }
    let launched: Awaited<ReturnType<typeof start>> | undefined
    context.runner.start = async (request) => {
      await temp.db.query('DELETE FROM claims')
      await vi.advanceTimersByTimeAsync(CLAIM_HEARTBEAT_MS)
      await beat
      launched = await start(request)
      return launched
    }
    try {
      await createTicket()
      await dispatcher.start()
      await vi.waitFor(async () => {
        expect(launched && (await context.runner.state(launched))).toBe('dead')
      })
    } finally {
      await dispatcher.stop()
      vi.useRealTimers()
    }
  })

  it('stops a running cloud agent once the budget is used up', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { start } = context.runner
    let launched: Awaited<ReturnType<typeof start>> | undefined
    context.runner.start = async (request) => (launched = await start(request))
    try {
      await temp.db.query(`UPDATE machines SET kind = 'cloud' WHERE id = 'host'`)
      const ticket = await createTicket()
      await temp.db.query(
        `INSERT INTO ticket_overrides (ticket_id, runner) VALUES ($1, '{"kind":"cloud-only"}')`,
        [ticket.id]
      )
      await dispatcher.start()
      await vi.waitFor(() => expect(launched).toBeDefined())
      await temp.db.query(
        `INSERT INTO budgets (scope_kind, scope_id, limit_amount) VALUES ('global', NULL, 1)`
      )
      await temp.db.query(
        `INSERT INTO spend (ticket_id, machine_id, amount) VALUES ($1, 'host', 1)`,
        [ticket.id]
      )
      await vi.advanceTimersByTimeAsync(CLAIM_HEARTBEAT_MS)
      await vi.waitFor(async () => {
        expect(await context.runner.state(launched!)).toBe('dead')
      })
      finishRun({ kind: 'crash', reason: 'stopped', cost: 0 })
      await reaches(ticket.id, 'needs-owner')
    } finally {
      await dispatcher.stop()
      vi.useRealTimers()
    }
  })

  it.each([
    ['a result', 'done' as const],
    ['an approval wait', 'needs-approval' as const]
  ])('never writes %s over a claim a person has already released', async (_case, status) => {
    if (status === 'needs-approval') {
      await context.workflows.save(owner, {
        name: 'gated',
        steps: [{ name: 'run', needsApproval: true }],
        runner: { kind: 'any' },
        requiredSecrets: []
      })
      context.approvals.request = async (_actor, ticketId, step) => ({
        id: 'a',
        ticketId,
        step,
        decision: 'pending',
        requestedAt: NOW.toISOString(),
        decidedBy: null,
        approver: null,
        claimNumber: null,
        note: null,
        round: null
      })
    }
    const ticket = await createTicket(status === 'needs-approval' ? 'gated' : undefined)
    const person = createClaimService({ ...context, db: temp.connect() })

    // A person releases just as the status is about to be written.
    let release: Promise<void> | undefined
    const { transaction } = context.db
    context.db.transaction = (work) =>
      transaction((tx) =>
        work({
          query: async (sql, params) => {
            if (!release && sql.startsWith('UPDATE tickets SET') && params?.includes(status)) {
              let settled = false
              const claim = await person.get(owner, ticket.id)
              release = person.release(owner, claim!).finally(() => (settled = true))
              // Until the release has committed, or is queued behind this write.
              await vi.waitFor(async () => {
                const waiting = await temp.db.query(
                  "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
                expect(settled || waiting.length > 0).toBe(true)
              })
            }
            return tx.query(sql, params)
          }
        })
      )
    await dispatcher.start()
    if (status === 'done') {
      await reaches(ticket.id, 'running')
      finishRun({ kind: 'done', cost: 0, summary: '' })
    }
    await reaches(ticket.id, status)
    await release

    const events = await context.tickets.history(owner, ticket.id)
    const written = events.findIndex((event) =>
      JSON.stringify(event.data).includes(`"status":"${status}"`)
    )
    const released = events.findIndex((event) => event.type === 'claim.released')
    expect(written).toBeGreaterThan(-1)
    expect(released).toBeGreaterThan(written)
  })

  it('runs a ticket afresh when a person reopens it during an approval wait', async () => {
    context.approvals = createApprovalService(context)
    await context.workflows.save(owner, {
      name: 'gated',
      steps: [
        { name: 'build', needsApproval: false },
        { name: 'ship', needsApproval: true }
      ],
      runner: { kind: 'any' },
      requiredSecrets: []
    })
    const ticket = await createTicket('gated')
    await dispatcher.start()
    finishRun({ kind: 'done', cost: 0, summary: '' })
    await reaches(ticket.id, 'needs-approval')

    // Retried: the run may still be settling the ticket when the person first reads it.
    await vi.waitFor(async () => {
      const { version } = await context.tickets.get(owner, ticket.id)
      await context.tickets.update(owner, ticket.id, version, { status: 'open' })
    })

    await expect.poll(() => started, { timeout: 5_000 }).toBe(2)
    await reaches(ticket.id, 'needs-approval')
  })

  it('keeps a reopening made while the run was still asking for the approval', async () => {
    const approvals = createApprovalService(context)
    let asked = 0
    context.approvals = {
      ...approvals,
      request: async (...args) => {
        const approval = await approvals.request(...args)
        asked += 1
        if (asked === 1) {
          const { version } = await context.tickets.get(owner, args[1])
          await context.tickets.update(owner, args[1], version, { status: 'open' })
        }
        return approval
      }
    }
    await context.workflows.save(owner, {
      name: 'gated',
      steps: [
        { name: 'build', needsApproval: false },
        { name: 'ship', needsApproval: true }
      ],
      runner: { kind: 'any' },
      requiredSecrets: []
    })
    const ticket = await createTicket('gated')
    await dispatcher.start()
    finishRun({ kind: 'done', cost: 0, summary: '' })

    await expect.poll(() => started, { timeout: 5_000 }).toBe(2)
    await reaches(ticket.id, 'needs-approval')
  })

  it('drops a run that was reopened and approved before it looked again', async () => {
    const approvals = createApprovalService(context)
    let looking = false
    let look = () => {}
    const gate = new Promise<void>((resolve) => {
      look = resolve
    })
    context.approvals = {
      ...approvals,
      list: async (actor, ticketId) => {
        looking = true
        await gate
        return approvals.list(actor, ticketId)
      }
    }
    await context.workflows.save(owner, {
      name: 'gated',
      steps: [
        { name: 'build', needsApproval: false },
        { name: 'ship', needsApproval: true }
      ],
      runner: { kind: 'any' },
      requiredSecrets: []
    })
    const ticket = await createTicket('gated')
    await dispatcher.start()
    finishRun({ kind: 'done', cost: 0, summary: '' })
    await vi.waitFor(() => expect(looking).toBe(true), { timeout: 5_000 })

    const { version } = await context.tickets.get(owner, ticket.id)
    await context.tickets.update(owner, ticket.id, version, { status: 'open' })
    const [approval] = await approvals.list(owner, ticket.id)
    await approvals.decide(owner, approval.id, 'approved')
    // The frozen clock would tie this approval with the next run's.
    context.clock = { now: () => new Date(NOW.getTime() + 1_000) }
    look()

    // A stale run would launch `ship` and finish; a fresh one builds and asks again.
    await expect.poll(() => started, { timeout: 5_000 }).toBe(2)
    await reaches(ticket.id, 'needs-approval')
  })

  it('claims nothing while run agents is off, then lets a running agent finish after switch-off', async () => {
    await context.machines.setRunAgents(owner, 'host', false)
    const ticket = await createTicket()
    await dispatcher.start()
    expect((await context.tickets.get(owner, ticket.id)).status).not.toBe('running')
    expect(await dispatcher.launch(owner, ticket.id)).toContain(
      'Not started yet: Run agents is off'
    )
    expect(await temp.db.query('SELECT 1 FROM claims')).toHaveLength(0)

    await context.machines.setRunAgents(owner, 'host', true)
    await dispatcher.launch(owner, ticket.id)
    await reaches(ticket.id, 'running')
    await context.machines.setRunAgents(owner, 'host', false)
    finishRun({ kind: 'done', cost: 0, summary: '' })
    await reaches(ticket.id, 'done')
    expect(started).toBe(1)
  })

  it('reopens a done ticket and starts it in the same launch', async () => {
    const ticket = await createTicket()
    finishRun({ kind: 'done', cost: 0, summary: '' })
    await dispatcher.launch(owner, ticket.id)
    await reaches(ticket.id, 'done')

    await expect(dispatcher.launch(owner, ticket.id)).rejects.toThrow('--reopen')
    const viewer: Actor = { ...owner, role: 'viewer' }
    const again = { reopen: true, reason: 'Missed a case' }
    await expect(dispatcher.launch(viewer, ticket.id, again)).rejects.toMatchObject({
      code: 'forbidden'
    })
    expect((await context.tickets.get(owner, ticket.id)).status).toBe('done')

    // The first run may still be closing here: the launch has to outlast it.
    expect(await dispatcher.launch(owner, ticket.id, again)).toBeNull()
    await expect.poll(() => started).toBe(2)
    const history = await context.tickets.history(owner, ticket.id)
    expect(history.map((event) => event.data.changes)).toContainEqual({
      status: 'open',
      reason: 'Missed a case'
    })
  })

  const holdElsewhere = async (ticketId: string) => {
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('other', 'owner', 'Other', 'computer', true, $1)`,
      [NOW]
    )
    const claim = await context.claims.claim(owner, ticketId, 'other')
    return claim!
  }

  it.each([
    ['this launch', false],
    ['a tick', true]
  ])('waits for an old claim, then %s starts the ticket once', async (_case, ticking) => {
    const ticket = await createTicket()
    const claim = await holdElsewhere(ticket.id)
    if (ticking) {
      await dispatcher.start()
    }
    let settled = false
    const launch = dispatcher.launch(owner, ticket.id).finally(() => (settled = true))
    // ast-grep-ignore: test-no-real-time-wait -- proves the launch is still waiting; a negative cannot be polled
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect([settled, started]).toEqual([false, 0])

    await context.claims.release(owner, claim)
    expect(await launch).toBeNull()
    await reaches(ticket.id, 'running')
    await expect.poll(() => started).toBe(1)
  })

  it('says a reopened ticket is queued when the old claim outlasts the wait', async () => {
    hostOptions.launchWaitMs = 0
    const ticket = await createTicket()
    const claim = await holdElsewhere(ticket.id)
    await context.tickets.update(owner, ticket.id, ticket.version, { status: 'done' })
    const again = { reopen: true, reason: 'Again' }

    // An agent may not write over a ticket another machine holds, here as in a move.
    const agent: Actor = { kind: 'agent', memberId: 'owner', machineId: 'host', role: 'owner' }
    expect(await dispatcher.launch(agent, ticket.id, again)).toContain('Nothing new started')
    expect((await context.tickets.get(owner, ticket.id)).status).toBe('done')

    expect(await dispatcher.launch(owner, ticket.id, again)).toContain('Queued: run 1 on Other')
    expect((await context.tickets.get(owner, ticket.id)).status).toBe('open')
    await context.claims.release(owner, claim)
    await dispatcher.start()
    await reaches(ticket.id, 'running')
  })

  it('does not park a ticket another engine claimed after it was read', async () => {
    await context.workflows.save(owner, {
      name: 'secretive',
      steps: [{ name: 'run', needsApproval: false }],
      runner: { kind: 'any' },
      requiredSecrets: ['TOKEN']
    })
    const ticket = await createTicket('secretive')
    const { list } = context.tickets
    context.tickets.list = async (actor, filter) => {
      const tickets = await list(actor, filter)
      context.tickets.list = list
      await list(owner).then(([read]) =>
        context.tickets.update(owner, read.id, read.version, { status: 'running' })
      )
      return tickets
    }
    await dispatcher.start()
    await dispatcher.stop()
    expect((await context.tickets.get(owner, ticket.id)).status).toBe('running')
  })

  it.each([
    ['a secret the host lacks', { runner: { kind: 'any' as const }, requiredSecrets: ['TOKEN'] }],
    [
      'a pinned machine long offline',
      { runner: { kind: 'machine' as const, machineId: 'away' }, requiredSecrets: [] }
    ]
  ])('sends a ticket with %s to the owner without starting it', async (_case, rules) => {
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('away', 'owner', 'Away', 'computer', true, $1::timestamptz - interval '1 day')`,
      [NOW]
    )
    await context.workflows.save(owner, {
      name: 'w',
      steps: [{ name: 'run', needsApproval: false }],
      ...rules
    })
    const ticket = await createTicket('w')
    await dispatcher.start()
    await reaches(ticket.id, 'needs-owner')
    expect(started).toBe(0)
  })

  it.each([
    ['last heard from', NOW],
    ['that never connected', null]
  ])(
    'sends a waiting ticket to the owner 30 minutes after a pinned machine %s',
    async (_case, lastSeenAt) => {
      await temp.db.query(
        `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
         VALUES ('away', 'owner', 'Away', 'computer', true, $1)`,
        [lastSeenAt]
      )
      await context.workflows.save(owner, {
        name: 'w',
        steps: [{ name: 'run', needsApproval: false }],
        runner: { kind: 'machine', machineId: 'away' },
        requiredSecrets: []
      })
      const ticket = await createTicket('w')
      const statusAfter = async (elapsedMs: number): Promise<TicketStatus> => {
        context.clock = { now: () => new Date(NOW.getTime() + elapsedMs) }
        await dispatcher.start()
        await dispatcher.stop()
        return (await context.tickets.get(owner, ticket.id)).status
      }
      expect(await statusAfter(0)).toBe('waiting')
      expect(await statusAfter(30 * 60_000 - 1000)).toBe('waiting')
      expect(await statusAfter(30 * 60_000)).toBe('needs-owner')
      expect(started).toBe(0)
    }
  )
})
