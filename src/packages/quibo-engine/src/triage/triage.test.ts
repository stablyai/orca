import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TEST_DSN_ENV,
  TriageFailedError,
  type EngineContext,
  type RunFailure,
  type TriageAgent,
  type TriageVerdict
} from '../contracts'
import { createBudgetService } from '../budget'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createTicketService } from '../tickets'
import { createTriage } from '.'

describe.skipIf(!process.env[TEST_DSN_ENV])('triage', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let now: Date
  let told: string[]

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind) VALUES ('m', 'owner', 'M', 'computer')`
    )
    await temp.db.query(`INSERT INTO projects (id, name, repo) VALUES ('p', 'P', '/repo')`)
    for (const id of ['a', 'b']) {
      await temp.db.query(
        `INSERT INTO tickets (id, project_id, title, body, status, reason, priority, created_at, updated_at)
         VALUES ($1, 'p', 'Broken', 'Do it', 'needs-owner', 'crashed', 0, now(), now())`,
        [id]
      )
    }
    now = new Date('2026-01-01T00:00:00Z')
    told = []
    const partial = {
      config: {
        dsn: temp.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake',
        options: { triage: { maxCostPerRun: 1, maxCost: 2 }, dispatcher: { machineId: 'm' } }
      },
      clock: { now: () => now },
      runner: { tail: async () => 'Error: ENOSPC' },
      definitions: { enabled: async () => [] }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    context = partial as unknown as EngineContext
    context.db = createDatabase(context)
    context.events = createEventStore(context)
    context.tickets = createTicketService(context)
    context.budget = createBudgetService(context)
  })

  afterEach(async () => {
    await context.db.close()
    await temp.drop()
  })

  const owner = { kind: 'engine', memberId: null, machineId: null, role: 'owner' } as const

  const failure = (ticketId: string, mayRequeue = true): RunFailure => ({
    ticketId,
    step: 'run',
    kind: 'crash',
    reason: 'crashed',
    session: { id: 's', ticketId, workspacePath: null },
    mayRequeue
  })

  const triageWith = (verdict: TriageVerdict) => {
    const briefs: unknown[] = []
    const agent: TriageAgent = {
      async triage(brief) {
        briefs.push(brief)
        return { verdict, cost: 1 }
      }
    }
    const lead = { tell: async (_ticket: unknown, message: string) => void told.push(message) }
    return { triage: createTriage(context, agent, lead), briefs }
  }

  const ticket = async (id: string) =>
    (
      await temp.db.query<{ status: string; body: string }>(
        'SELECT status, body FROM tickets WHERE id = $1',
        [id]
      )
    )[0]

  const events = async (type: string) =>
    (await temp.db.query('SELECT 1 FROM events WHERE type = $1', [type])).length

  it('requeues with the fix, and runs once per ticket per hour however often it is told', async () => {
    const { triage, briefs } = triageWith({
      action: 'retry',
      diagnosis: 'The disk filled up',
      fix: 'Clean the build cache before building'
    })

    for (let i = 0; i < 3; i += 1) {
      triage.escalate(failure('a'), null)
    }
    await triage.idle()

    expect(briefs).toHaveLength(1)
    expect(briefs[0]).toMatchObject({ terminal: 'Error: ENOSPC', failure: { ticketId: 'a' } })
    expect(await ticket('a')).toEqual({
      status: 'open',
      body: 'Do it\n\n---\nTriage fix for the next run:\nClean the build cache before building'
    })
    expect(told).toEqual([])

    // Failed again within the hour: Needs you, no second triage.
    await temp.db.query(`UPDATE tickets SET status = 'needs-owner', reason = 'crashed'`)
    const again = triageWith({ action: 'requeue', diagnosis: 'x' })
    again.triage.escalate(failure('a'), null)
    await again.triage.idle()
    expect(again.briefs).toHaveLength(0)
    expect((await ticket('a')).status).toBe('needs-owner')
    expect(told).toEqual(["Ticket #1 failed again after triage's retry: crashed"])

    now = new Date(now.getTime() + 61 * 60_000)
    const later = triageWith({ action: 'retry', diagnosis: 'Still full', fix: 'Free 10 GB' })
    later.triage.escalate(failure('a'), null)
    await later.triage.idle()
    expect(later.briefs).toHaveLength(1)
    // A second fix replaces the first instead of piling up.
    expect((await ticket('a')).body).toBe('Do it\n\n---\nTriage fix for the next run:\nFree 10 GB')
  })

  it('never requeues a ticket an agent may still hold or a person changed: it tells the lead', async () => {
    const { triage } = triageWith({ action: 'requeue', diagnosis: 'Looks transient' })
    triage.escalate(failure('a', false), null)
    await triage.idle()
    expect(await ticket('a')).toMatchObject({ status: 'needs-owner' })
    expect(told).toEqual(['Ticket #1 needs you: Looks transient'])

    let release = (): void => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow: TriageAgent = {
      async triage() {
        await gate
        return { verdict: { action: 'requeue', diagnosis: 'Transient' }, cost: 0 }
      }
    }
    const lead = { tell: async (_ticket: unknown, message: string) => void told.push(message) }
    const racing = createTriage(context, slow, lead)
    racing.escalate(failure('b'), null)
    await expect.poll(() => events('triage.started')).toBe(2)
    await temp.db.query(
      `UPDATE tickets SET status = 'cancelled', version = version + 1 WHERE id = 'b'`
    )
    release()
    await racing.idle()
    expect((await ticket('b')).status).toBe('cancelled')
  })

  it('refuses once the budget is spent, and tells the lead what it could not fix', async () => {
    const { triage } = triageWith({
      action: 'diagnose',
      diagnosis: 'The API key was revoked',
      leadMessage: 'Ticket #1: rotate the API key'
    })
    triage.escalate(failure('a'), null)
    await triage.idle()
    expect(told).toEqual(['Ticket #1: rotate the API key'])

    // 1 spent of 2, and the next may spend 1 more: still allowed. Then nothing is left.
    const second = triageWith({ action: 'diagnose', diagnosis: 'x' })
    second.triage.escalate(failure('b'), null)
    await second.triage.idle()
    expect(second.briefs).toHaveLength(1)

    now = new Date(now.getTime() + 61 * 60_000)
    const third = triageWith({ action: 'diagnose', diagnosis: 'x' })
    third.triage.escalate(failure('b'), null)
    await third.triage.idle()
    expect(third.briefs).toHaveLength(0)
    expect(await events('triage.refused')).toBe(1)
  })

  it('never triages its own requeue again, however long that run took', async () => {
    const first = triageWith({ action: 'requeue', diagnosis: 'Looks transient' })
    first.triage.escalate(failure('a'), null)
    await first.triage.idle()
    expect((await ticket('a')).status).toBe('open')

    now = new Date(now.getTime() + 3 * 60 * 60_000)
    await temp.db.query(`UPDATE tickets SET status = 'needs-owner' WHERE id = 'a'`)
    const again = triageWith({ action: 'requeue', diagnosis: 'Looks transient' })
    again.triage.escalate(failure('a'), null)
    await again.triage.idle()
    expect(again.briefs).toHaveLength(0)
    expect((await ticket('a')).status).toBe('needs-owner')
    expect(told).toEqual(["Ticket #1 failed again after triage's requeue: crashed"])
  })

  it('starts no agent for a ticket a person cancelled while its run ended', async () => {
    await temp.db.query(`UPDATE tickets SET status = 'stopping' WHERE id = 'a'`)
    const { triage, briefs } = triageWith({ action: 'requeue', diagnosis: 'x' })
    triage.escalate(failure('a'), null)
    await triage.idle()
    expect(briefs).toHaveLength(0)
    expect(told).toEqual([])
  })

  it('counts what a failed triage cost against the cap', async () => {
    let started = 0
    const failing: TriageAgent = {
      async triage() {
        started += 1
        throw new TriageFailedError('over its budget', 1.5)
      }
    }
    const triage = createTriage(context, failing, { tell: async () => {} })
    triage.escalate(failure('a'), null)
    await triage.idle()
    // 1.5 spent of 2 leaves too little for another run at 1.
    triage.escalate(failure('b'), null)
    await triage.idle()
    expect(started).toBe(1)
    expect(await events('triage.refused')).toBe(1)
  })

  it('bills its cost as ticket spend, so a ticket or project budget counts it', async () => {
    const { triage } = triageWith({ action: 'diagnose', diagnosis: 'x' })
    triage.escalate(failure('a'), null)
    await triage.idle()

    const project = await context.budget.spend(owner, { kind: 'project', id: 'p' })
    expect(project).toMatchObject([{ ticketId: 'a', machineId: 'm', amount: 1 }])
    expect(await events('spend.recorded')).toBe(1)
  })

  it('after a restart, counts a triage its dead engine left open at what it recorded', async () => {
    // Spent the whole cap, then died before finishing; the 0.5 it recorded is what it cost.
    const dead = createTriage(
      context,
      {
        triage: () => new Promise(() => {})
      },
      { tell: async () => {} }
    )
    dead.escalate(failure('a'), null)
    await expect.poll(() => events('triage.started')).toBe(1)
    const [started] = await temp.db.query<{ uid: string }>(
      `SELECT data->>'spendUid' AS uid FROM events WHERE type = 'triage.started'`
    )
    await context.budget.record(owner, {
      ticketId: 'a',
      machineId: 'm',
      amount: 0.5,
      uid: started.uid
    })

    // An open triage counts at 1, so 0.5 + 1 + 1 > 2 would refuse; closed, 0.5 + 1 fits.
    const { triage, briefs } = triageWith({ action: 'diagnose', diagnosis: 'x' })
    triage.escalate(failure('b'), null)
    await triage.idle()
    expect(briefs).toHaveLength(1)
    const [abandoned] = await temp.db.query<{ cost: number }>(
      `SELECT (data->>'cost')::float8 AS cost FROM events WHERE type = 'triage.failed'`
    )
    expect(abandoned).toEqual({ cost: 0.5 })
  })
})
