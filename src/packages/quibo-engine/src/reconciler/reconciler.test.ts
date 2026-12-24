import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClaimService } from '../claims'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type Finding,
  type PullRequest,
  type RunRequest,
  type SessionInspection,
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
import { NO_FACTS, saveFacts } from '../tickets/ticket-facts'
import { createWorkflowService } from '../workflows'
import { createGhPullRequestLookup, githubSlug, supersededBy } from './github'
import { firstRunPassed, type CiRun } from './pull-request-facts'
import { createReconciler } from '.'

const START = new Date('2026-01-01T00:00:00Z')
const HOUR_MS = 3_600_000

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: null, machineId: 'host', role: 'owner' }

it('reads the repository of a GitHub remote, and of nothing else', () => {
  expect(githubSlug('https://github.com/acme/widgets.git')).toBe('acme/widgets')
  expect(githubSlug('git@github.com:acme/widgets.git\n')).toBe('acme/widgets')
  expect(githubSlug('ssh://git@github.com/acme/widgets')).toBe('acme/widgets')
  expect(githubSlug('https://example.com/github.com/acme/widgets')).toBeNull()
})

it('reads which pull request a comment says replaced this one', () => {
  expect(supersededBy(['Superseded by #389'])).toBe(389)
  expect(
    supersededBy([
      'Relaunched.',
      'Superseded by https://github.com/acme/widgets/pull/389 (redone).'
    ])
  ).toBe(389)
  expect(supersededBy(['This is not superseded by #389'])).toBeNull()
})

it('finds the pull requests of every branch of a ticket, and of no other ticket or fork', async () => {
  const row = (number: number, headRefName: string, isCrossRepository = false) => ({
    number,
    state: 'OPEN',
    closedAt: null,
    headRefName,
    isCrossRepository,
    comments: []
  })
  const exact = [row(385, 'quibo/ticket-49-6f0d57a1')]
  const searched = [
    ...exact,
    row(389, 'quibo/ticket-49-6f0d57a1-2'),
    row(390, 'quibo/ticket-490-aaaaaaaa'),
    row(391, 'quibo/ticket-49-6f0d57a1', true)
  ]
  let searchCode = 0
  const lookup = createGhPullRequestLookup(async (_program, args) => {
    const search = args.includes('--search=head:quibo/ticket-49-')
    return {
      code: search ? searchCode : 0,
      stdout: JSON.stringify(search ? searched : exact),
      stderr: ''
    }
  })
  const find = () => lookup.find('https://github.com/acme/widgets', 'quibo/ticket-49-6f0d57a1')

  expect((await find())?.map((entry) => entry.number)).toEqual([385, 389])
  searchCode = 1
  expect(await find()).toBeNull()
})

it('reads a request for changes, open threads and re-run checks of the last commit', async () => {
  const review = (id: string, login: string, state: string, minute: number) => ({
    id,
    state,
    author: { login },
    commit: { oid: 'c1' },
    body: `${id} says`,
    submittedAt: `2026-01-01T00:0${minute}:00Z`
  })
  const check = (name: string, conclusion: string, minute: number) => ({
    __typename: 'CheckRun',
    name,
    workflowName: 'ci',
    status: 'COMPLETED',
    conclusion,
    startedAt: `2026-01-01T00:0${minute}:00Z`
  })
  const view = {
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    state: 'OPEN',
    isDraft: false,
    headRefName: 'b',
    headRefOid: 'c1',
    mergeable: 'MERGEABLE',
    createdAt: '2026-01-01T00:00:00Z',
    author: { login: 'writer' },
    reviews: [
      review('r1', 'first', 'CHANGES_REQUESTED', 1),
      { ...review('r2', 'second', 'CHANGES_REQUESTED', 1), commit: { oid: 'c0' } },
      // A comment leaves the request; an approval ends it.
      review('r3', 'first', 'COMMENTED', 2),
      { ...review('r4', 'second', 'APPROVED', 2), commit: { oid: 'c0' } }
    ],
    statusCheckRollup: [check('unit', 'FAILURE', 1), check('unit', 'SUCCESS', 2)]
  }
  const thread = (isResolved: boolean) => ({
    id: 'T1',
    isResolved,
    path: 'a.ts',
    comments: { nodes: [{ body: 'Why?', author: { login: 'first', __typename: 'Bot' } }] }
  })
  const lookup = createGhPullRequestLookup(async (program, args) => {
    const page = args.includes('after=next')
      ? { pageInfo: { hasNextPage: false }, nodes: [thread(false)] }
      : { pageInfo: { hasNextPage: true, endCursor: 'next' }, nodes: [thread(true)] }
    const answer =
      program === 'git'
        ? 'git@github.com:acme/widgets.git'
        : JSON.stringify(
            args[1] === 'graphql'
              ? { data: { repository: { pullRequest: { reviewThreads: page } } } }
              : args[1] === 'view'
                ? view
                : { total_count: 0, workflow_runs: [] }
          )
    return { code: 0, stdout: answer, stderr: '' }
  })

  expect(await lookup.facts?.('/repo', 7, null)).toMatchObject({
    head: 'c1',
    review: {
      checks: 1,
      running: false,
      failed: [],
      changes: [{ id: 'r1', author: 'first', body: 'r1 says' }],
      threads: {
        open: 1,
        first: [{ id: 'T1', bot: true, author: 'first', path: 'a.ts', body: 'Why?' }]
      },
      reviewed: ['first']
    }
  })
})

it('judges the first CI run that finished, as it first ran', async () => {
  const run = (sha: string, minute: number, conclusion: string | null, attempts = 1): CiRun => ({
    id: minute,
    workflow_id: 1,
    head_sha: sha,
    status: conclusion ? 'completed' : 'in_progress',
    conclusion,
    created_at: `2026-01-01T00:0${minute}:00Z`,
    run_attempt: attempts
  })
  const first = (runs: CiRun[]) =>
    firstRunPassed(runs, async () => ({ status: 'completed', conclusion: 'failure' }))

  expect(await first([run('b', 2, 'success'), run('a', 1, 'failure')])).toBe(false)
  expect(await first([run('b', 2, 'failure'), run('a', 1, 'success')])).toBe(true)
  // A newer push cancelled the first.
  expect(await first([run('b', 2, 'success'), run('a', 1, 'cancelled')])).toBe(true)
  // A re-run turned it green.
  expect(await first([run('a', 1, 'success', 2)])).toBe(false)
  expect(await first([run('b', 2, 'success'), run('a', 1, null)])).toBeNull()
  expect(await first([{ ...run('a', 1, null), workflow_id: 2 }, run('a', 1, 'success')])).toBeNull()
  expect(await first([run('a', 1, 'skipped')])).toBeNull()
  expect(await first([])).toBeNull()
})

describe.skipIf(!process.env[TEST_DSN_ENV])('reconciler', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let reconciler: ReturnType<typeof createReconciler>
  let now: Date
  let pullRequests: PullRequest[] | null
  let inspection: SessionInspection
  let unclear: Finding[]

  beforeEach(async () => {
    now = START
    pullRequests = []
    inspection = { workspace: 'present', lastProgressAt: null }
    unclear = []
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await startNewTickets(temp.db)
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, $1)`,
      [START]
    )
    await temp.db.query(`INSERT INTO projects (id, name, repo) VALUES ('p', 'P', '/repo')`)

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
    context.runner = { ...createFakeRunner(context), inspect: async () => inspection }
    reconciler = createReconciler(context, {
      pullRequests: { find: async () => pullRequests },
      onUnclearCase: (finding) => {
        unclear.push(finding)
      }
    })
  })

  afterEach(async () => {
    await reconciler.stop()
    await context.db.close()
    await temp.drop()
  })

  /** A ticket as a dispatcher leaves it mid-run. */
  const running = async (withAgent: boolean) => {
    const created = await context.tickets.create(owner, { projectId: 'p', title: 'T' })
    const claim = (await context.claims.claim(engine, created.id, 'host'))!
    const current = await context.tickets.get(engine, created.id)
    const ticket = await context.tickets.update(engine, created.id, current.version, {
      status: 'running'
    })
    if (withAgent) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: all the fake reads
      await context.runner.start({ ticket, claimNumber: claim.claimNumber } as RunRequest)
    }
    return { ticket, claim }
  }

  const statusOf = async (ticket: Ticket) => (await context.tickets.get(owner, ticket.id)).status
  const kinds = async () =>
    (await reconciler.run(owner)).map((finding) => `${finding.kind}:${finding.action}`)

  it('closes a merged ticket only once nothing is working on it', async () => {
    const { ticket, claim } = await running(false)
    await context.claims.release(engine, claim)
    pullRequests = [{ number: 7, state: 'merged' }]

    expect(await kinds()).toEqual(['pr-merged:fixed'])
    expect(await statusOf(ticket)).toBe('done')
  })

  it('asks Omar about a merge under a live agent, once, and keeps its lease', async () => {
    const { ticket } = await running(true)
    pullRequests = [{ number: 7, state: 'merged' }]

    expect(await kinds()).toEqual(['pr-merged:unclear'])
    expect(await statusOf(ticket)).toBe('needs-owner')
    expect(await context.claims.get(engine, ticket.id)).not.toBeNull()
    expect(unclear).toHaveLength(1)

    const reopened = await context.tickets.get(owner, ticket.id)
    await context.tickets.update(owner, ticket.id, reopened.version, { status: 'running' })
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('running')
  })

  it('never closes a merged ticket that has steps left, and lets its run go on', async () => {
    await context.workflows.save(owner, {
      name: 'flow',
      steps: [
        { name: 'review', kind: 'check', needsApproval: false },
        { name: 'merge', kind: 'person', needsApproval: true, passesOn: 'merge' },
        { name: 'deploy', kind: 'person', needsApproval: true, requires: 'merge' }
      ],
      runner: { kind: 'any' },
      requiredSecrets: []
    })
    const { id } = await context.tickets.create(owner, {
      projectId: 'p',
      title: 'T',
      workflowName: 'flow'
    })
    const claim = (await context.claims.claim(engine, id, 'host'))!
    const set = async (status: 'waiting' | 'needs-owner') => {
      const { version } = await context.tickets.get(engine, id)
      return context.tickets.update(engine, id, version, { status })
    }
    const ticket = await set('waiting')
    const at = (step: string, index: number) =>
      context.db.query(
        `INSERT INTO ticket_positions (ticket_id, workflow, step, step_index, person_step, round,
           returns, reopens, claim_number, revision, machine_id, merges_from)
         VALUES ($1, 'flow', $2, $3, true, 1, 0, 0, 1, 1, 'host', $4)
         ON CONFLICT (ticket_id) DO UPDATE SET step = $2, step_index = $3`,
        [id, step, index, START]
      )
    await at('review', 0)
    const mergedAt = new Date(START.getTime() + 60_000).toISOString()
    pullRequests = [{ number: 7, state: 'merged', closedAt: mergedAt }]

    // The run that waits there holds the claim and sees the merge itself.
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('waiting')

    await context.claims.release(engine, claim)
    await at('deploy', 2)
    await set('needs-owner')
    await saveFacts(context.db, id, { ...NO_FACTS, prNumber: 7, prState: 'merged', mergedAt })
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('needs-owner')

    await at('review', 0)
    expect(await kinds()).toEqual(['pr-merged:fixed'])
    expect(await statusOf(ticket)).toBe('open')
  })

  it('leaves a ticket alone while a pull request is open or GitHub cannot be asked', async () => {
    const { ticket, claim } = await running(false)
    await context.claims.release(engine, claim)
    pullRequests = null
    expect(await kinds()).toEqual([])
    pullRequests = [
      { number: 6, state: 'merged' },
      { number: 7, state: 'open' }
    ]
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('running')
  })

  const CLOSED_AT = new Date(START.getTime() + 60_000).toISOString()
  const closed = (number: number): PullRequest => ({ number, state: 'closed', closedAt: CLOSED_AT })
  const commentsOf = async (ticket: Ticket) =>
    (await context.tickets.comments(owner, ticket.id)).map((message) => message.body)
  const trackedOf = async (ticket: Ticket) =>
    (await context.tickets.history(owner, ticket.id))
      .filter((event) => event.type === 'pull-request.tracked')
      .map((event) => event.data.number)

  it('asks Omar about the closed pull request of a ticket that has no other', async () => {
    const { ticket } = await running(true)
    pullRequests = [closed(385)]

    expect(await kinds()).toEqual(['pr-closed:unclear'])
    const after = await context.tickets.get(owner, ticket.id)
    expect(after.status).toBe('needs-owner')
    expect(after.reason).toBe('pull request #385 was closed without merging')
  })

  it('only comments when the closed pull request was replaced by an open one', async () => {
    const { ticket } = await running(true)
    pullRequests = [closed(385), { number: 389, state: 'open' }]

    expect(await kinds()).toEqual([])
    expect(await kinds()).toEqual([])
    expect(await context.tickets.get(owner, ticket.id)).toEqual(ticket)
    expect(await commentsOf(ticket)).toEqual([
      'Pull request #385 was closed because #389 replaced it. Nothing else changed.'
    ])
    expect(await trackedOf(ticket)).toEqual([389])
    expect(unclear).toEqual([])

    // GitHub's search index can lose sight of the replacement.
    pullRequests = [closed(385)]
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('running')

    pullRequests = [closed(385), closed(389)]
    expect(await kinds()).toEqual(['pr-closed:unclear'])
    expect((await context.tickets.get(owner, ticket.id)).reason).toBe(
      'pull request #389 was closed without merging'
    )
  })

  it('believes a comment that names the replacement', async () => {
    const { ticket } = await running(true)
    pullRequests = [{ ...closed(385), supersededBy: 389 }]

    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('running')
    expect(await commentsOf(ticket)).toHaveLength(1)
    expect(await trackedOf(ticket)).toEqual([389])
  })

  it('never stops a run that started after the pull request was closed', async () => {
    now = new Date(START.getTime() + 120_000)
    const { ticket } = await running(true)
    pullRequests = [closed(385)]
    expect(await kinds()).toEqual([])
    pullRequests = [{ ...closed(386), state: 'merged' }]
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('running')
  })

  it('does not block a ticket relaunched while GitHub was being asked', async () => {
    const { ticket, claim } = await running(false)
    await context.claims.release(engine, claim)
    const racing = createReconciler(context, {
      pullRequests: {
        find: async () => {
          now = new Date(START.getTime() + 120_000)
          const { version } = await context.tickets.get(owner, ticket.id)
          await context.tickets.update(owner, ticket.id, version, { status: 'open' })
          return [closed(385)]
        }
      }
    })

    expect(await racing.run(owner)).toEqual([])
    expect(await statusOf(ticket)).toBe('open')
  })

  it('records what GitHub says about a pull request, and keeps it while GitHub is away', async () => {
    const { ticket, claim } = await running(false)
    await context.claims.release(engine, claim)
    const branch = `quibo/ticket-${ticket.number}-${ticket.id.slice(0, 8)}`
    const url = 'https://github.com/acme/widgets/pull/7'
    const runUrl = 'https://github.com/acme/widgets/actions/runs'
    const check = (run: number, conclusion: string) => ({
      __typename: 'CheckRun',
      name: 'test',
      workflowName: 'ci',
      status: 'COMPLETED',
      conclusion,
      startedAt: `2026-01-01T00:0${run}:00Z`,
      detailsUrl: `${runUrl}/${run}/job/1`
    })
    const run = (id: number, conclusion: string) => ({
      id,
      workflow_id: 1,
      head_sha: `c${id}`,
      status: 'completed',
      conclusion,
      created_at: `2026-01-01T00:0${id}:00Z`
    })
    const review = (id: string, login: string, oid: string) => ({
      id,
      state: 'COMMENTED',
      author: { login },
      commit: { oid }
    })
    const view = {
      number: 7,
      url,
      state: 'OPEN',
      isDraft: false,
      headRefName: branch,
      createdAt: '2026-01-01T00:00:30Z',
      mergedAt: '',
      author: { login: 'writer' },
      reviews: [review('r0', 'writer', 'c1')],
      statusCheckRollup: [check(1, 'FAILURE')]
    }
    let exists = false
    let online = true
    let runs = [run(1, 'failure')]
    let reverts: unknown[] = []
    let deployments: unknown[] = []
    let calls: string[] = []
    const lookup = createGhPullRequestLookup(async (program, args) => {
      const reply = (value: unknown) => ({ code: online ? 0 : 1, stdout: JSON.stringify(value) })
      if (program === 'git') {
        return { code: 0, stdout: 'git@github.com:acme/widgets.git\n' }
      }
      calls.push(args[1])
      if (args[1] === 'graphql') {
        const commit = { deployments: { nodes: deployments } }
        const pullRequest = { commits: { nodes: [{ commit }] } }
        return reply(deployments.length > 0 ? { data: { repository: { pullRequest } } } : {})
      }
      if (args[0] === 'api') {
        return reply({ total_count: runs.length, workflow_runs: runs })
      }
      if (args[1] === 'view') {
        return reply(view)
      }
      if (args.includes('--search=revert in:title')) {
        return reply(reverts)
      }
      const { number, state } = view
      const row = { number, state, headRefName: branch, isCrossRepository: false, comments: [] }
      return reply(exists ? [row] : [])
    })
    const asking = createReconciler(context, { pullRequests: lookup })
    const factsAfter = async (minutes: number) => {
      now = new Date(now.getTime() + minutes * 60_000)
      calls = []
      await asking.run(owner)
      return (await context.tickets.list(owner))[0].facts
    }
    const unknown = {
      sourceUrl: null,
      prNumber: null,
      prUrl: null,
      prState: null,
      ciState: null,
      ciUrl: null,
      previewUrl: null,
      ciFirstPassed: null,
      reviewRounds: null,
      mergedAt: null,
      revertedBy: null
    }

    online = false
    expect(await factsAfter(0)).toBeNull()
    online = true
    const none = { ...unknown, branch, checkedAt: '2026-01-01T00:20:00.000Z' }
    expect(await factsAfter(20)).toEqual(none)

    exists = true
    const failed = {
      ...unknown,
      branch,
      prNumber: 7,
      prUrl: url,
      prState: 'open',
      ciState: 'failing',
      ciUrl: `${runUrl}/1`,
      ciFirstPassed: false,
      reviewRounds: 0,
      checkedAt: '2026-01-01T00:25:00.000Z'
    }
    expect(await factsAfter(5)).toEqual(failed)
    await context.tickets.list(owner)
    expect(await factsAfter(1)).toEqual(failed)
    expect(calls).not.toContain('view')

    online = false
    expect(await factsAfter(5)).toEqual(failed)
    online = true
    // The failed run is no longer listed; what it said stays.
    runs = [run(2, 'success')]
    view.reviews.push(review('r1', 'critic', 'c1'), review('r2', 'critic', 'c1'))
    view.reviews.push(review('r3', 'critic', 'c2'))
    view.statusCheckRollup.push(check(2, 'SUCCESS'))
    const deployment = (environment: string, state: string, environmentUrl: string) => ({
      environment,
      latestStatus: { state, environmentUrl }
    })
    deployments = [
      deployment('Preview', 'SUCCESS', 'https://old.example.com/'),
      deployment('Preview', 'SUCCESS', 'https://pr-7.example.com/'),
      deployment('Preview', 'SUCCESS', 'javascript:alert(1)'),
      deployment('Preview', 'FAILURE', 'https://failed.example.com/'),
      deployment('Production', 'SUCCESS', 'https://example.com/')
    ]
    const passed = { ...failed, ciState: 'passing', ciUrl: `${runUrl}/2`, reviewRounds: 2 }
    const previewed = { ...passed, previewUrl: 'https://pr-7.example.com/' }
    expect(await factsAfter(15)).toEqual({ ...previewed, checkedAt: '2026-01-01T00:46:00.000Z' })
    // GitHub answered, but not about deployments.
    deployments = []
    expect(await factsAfter(1)).toEqual({ ...previewed, checkedAt: '2026-01-01T00:46:00.000Z' })
    expect(await factsAfter(4)).toEqual({ ...previewed, checkedAt: '2026-01-01T00:51:00.000Z' })

    view.state = 'MERGED'
    view.mergedAt = '2026-01-01T00:50:00Z'
    const merged = {
      ...passed,
      prState: 'merged',
      mergedAt: '2026-01-01T00:50:00.000Z',
      checkedAt: '2026-01-01T00:56:00.000Z'
    }
    expect(await factsAfter(5)).toEqual(merged)
    expect(await statusOf(ticket)).toBe('done')
    expect((await context.tickets.list(owner))[0]).toMatchObject({
      pullRequest: { review: 'none', checks: 1 },
      lastRun: { machineId: 'host' }
    })

    reverts = [
      { number: 8, title: 'Revert "T"', body: 'Reverts acme/other#7' },
      { number: 9, title: 'Revert "T"', body: 'Reverts acme/widgets#7' }
    ]
    expect(await factsAfter(5)).toEqual(merged)
    expect(calls).toEqual([])
    expect(await factsAfter(60)).toEqual({ ...merged, revertedBy: 9 })
    expect(calls).toEqual(['list'])
  })

  it('never calls a ticket stuck or orphaned without proof', async () => {
    const { ticket } = await running(true)
    inspection = { workspace: 'unknown', lastProgressAt: null }
    now = new Date(START.getTime() + 60_000)
    expect(await kinds()).toEqual([])

    inspection = { workspace: 'present', lastProgressAt: START.toISOString() }
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('running')
  })

  it('releases only an expired lease, and requeues nothing itself', async () => {
    const { ticket } = await running(false)
    expect(await kinds()).toEqual([])
    expect(await context.claims.get(engine, ticket.id)).not.toBeNull()

    now = new Date(START.getTime() + HOUR_MS)
    expect(await kinds()).toEqual(['lease-offline:fixed'])
    expect(await context.claims.expired()).toEqual([])
    expect(await statusOf(ticket)).toBe('running')
  })

  it('flags the kept worktree of a done ticket once, without reopening it', async () => {
    const { ticket, claim } = await running(true)
    await context.claims.release(engine, claim)
    await context.tickets.update(engine, ticket.id, ticket.version, { status: 'done' })
    context.runner.cleanup = async () => 'it has uncommitted changes'

    expect(await kinds()).toEqual(['worktree-kept:unclear'])
    expect(await kinds()).toEqual([])
    expect(await statusOf(ticket)).toBe('done')
  })
})
