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
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createMachineService } from '../machines'
import { createFakeRunner } from '../runner/fake'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { githubSlug } from './github'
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
