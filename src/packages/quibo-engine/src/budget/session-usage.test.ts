import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type ModelUsage,
  type RunUsage
} from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore } from '../tickets'
import { createBudgetService } from '.'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const viewer: Actor = { ...owner, role: 'viewer' }
const cloud: Actor = { kind: 'machine', memberId: 'r', machineId: 'box', role: 'cloud-runner' }

const known = (model: string, input: number, costUsd: number): ModelUsage => ({
  model,
  tokens: { input, output: 10, cacheRead: 3, cacheWrite: 2 },
  costUsd,
  unknown: null
})
const lost: ModelUsage = { model: null, tokens: null, costUsd: null, unknown: 'no-transcript' }
const session = (endedAt: string | null, ...models: ModelUsage[]): RunUsage => ({
  runner: 'orca',
  agent: 'claude',
  agentSessionId: 's',
  claimNumber: 1,
  step: 'run',
  startedAt: null,
  endedAt,
  models
})

describe.skipIf(!process.env[TEST_DSN_ENV])('session usage', () => {
  let temp: TemporaryDatabase
  let budget: ReturnType<typeof createBudgetService>
  const record = (ticketId: string, usage: RunUsage, uid = randomUUID()) =>
    budget.record(owner, {
      ticketId,
      machineId: 'box',
      amount: usage.models.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0),
      uid,
      usage
    })

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`
      INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner'), ('r', 'R', 'cloud-runner');
      INSERT INTO machines (id, owner_id, name, kind) VALUES ('box', 'r', 'Box', 'cloud');
      INSERT INTO projects (id, name) VALUES ('p', 'P');
      INSERT INTO tickets (id, project_id, title) VALUES ('t', 'p', 'T'), ('u', 'p', 'U');
      INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
        VALUES ('t', 'box', 'l', 1, '2026-02-01T00:00:00Z')`)
    const partial = { db: temp.db, clock: { now: () => new Date('2026-01-14T00:00:00Z') } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: budget reads only these and events
    const context = partial as unknown as EngineContext
    context.events = createEventStore(context)
    budget = createBudgetService(context)
  })
  afterEach(() => temp.drop())

  it('totals per ticket, model and UTC week, and keeps unknown apart from 0', async () => {
    // Sunday 23:30 UTC and the Monday after it.
    await record('t', session('2026-01-04T23:30:00Z', known('a', 100, 0.1), known('b', 5, 0.2)))
    await record('t', session('2026-01-05T00:00:00Z', known('a', 1, 0.3), lost))
    await record('u', session(null, lost))

    const tokens = (input: number, sessions: number) => ({
      input,
      output: 10 * sessions,
      cacheRead: 3 * sessions,
      cacheWrite: 2 * sessions
    })
    expect(await budget.usage(owner, { by: 'ticket' })).toEqual({
      currency: 'USD',
      by: 'ticket',
      totals: [
        { key: 't', sessions: 2, unknownSessions: 1, tokens: tokens(106, 3), cost: 0.6 },
        { key: 'u', sessions: 1, unknownSessions: 1, tokens: null, cost: null }
      ]
    })
    const by = async (query: Parameters<typeof budget.usage>[1]) =>
      (await budget.usage(viewer, query)).totals.map(({ key, cost }) => [key, cost])
    expect(await by({ by: 'model' })).toEqual([
      ['a', 0.4],
      ['b', 0.2],
      [null, null]
    ])
    expect(await by({ by: 'agent' })).toEqual([['claude', 0.6]])
    expect(await by({ by: 'week' })).toEqual([
      ['2025-12-29', 0.3],
      ['2026-01-05', 0.3],
      ['2026-01-12', null]
    ])
    expect(await by({ by: 'ticket', from: '2026-01-05T00:00:00Z' })).toEqual([
      ['t', 0.3],
      ['u', null]
    ])
  })

  it('adds a session and its spend once, and no spend for a cost nobody knows', async () => {
    const uid = randomUUID()
    await record('t', session(null, known('a', 1, 0.25)), uid)
    // A second reading that found more must not add to the first.
    await record('t', session(null, known('a', 1, 0.25), known('b', 9, 5)), uid)
    const unread = randomUUID()
    await record('t', session(null, lost), unread)
    await record('t', session(null, known('a', 1, 7)), unread)

    expect(await budget.spend(owner, { kind: 'ticket', id: 't' })).toMatchObject([{ amount: 0.25 }])
    expect((await budget.usage(owner, { by: 'ticket' })).totals).toMatchObject([
      { sessions: 2, unknownSessions: 1, cost: 0.25 }
    ])
  })

  it('shows a cloud runner only the ticket it holds', async () => {
    await record('t', session(null, known('a', 1, 0.25)))
    await record('u', session(null, known('a', 1, 9)))

    expect((await budget.usage(cloud, { by: 'ticket', ticketId: 't' })).totals).toMatchObject([
      { key: 't', cost: 0.25 }
    ])
    for (const query of [{ by: 'week' }, { by: 'ticket', ticketId: 'u' }] as const) {
      await expect(budget.usage(cloud, query)).rejects.toMatchObject({ code: 'forbidden' })
    }
  })
})
