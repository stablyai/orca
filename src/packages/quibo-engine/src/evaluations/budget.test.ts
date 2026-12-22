import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type EvaluationAgent,
  type TicketOutcome
} from '../contracts'
import { createBudgetService } from '../budget'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createTicketService } from '../tickets'
import { HeadlessFailedError } from '../triage/headless-claude'
import { createEvaluations } from '.'

const PERSON: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const change = { commitSha: 'a'.repeat(40), files: [], complete: true }

describe.skipIf(!process.env[TEST_DSN_ENV])('the evaluation budget', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let now: Date

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`
      INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner');
      INSERT INTO machines (id, owner_id, name, kind) VALUES ('m', 'owner', 'M', 'computer');
      INSERT INTO projects (id, name, repo) VALUES ('p', 'P', '/repo');
      INSERT INTO tickets (id, project_id, title, status)
        SELECT id, 'p', 'T', 'done' FROM unnest(ARRAY['a', 'b', 'c', 'd']) id;
      INSERT INTO ticket_facts (ticket_id, pr_number, pr_state)
        SELECT id, 1, 'merged' FROM tickets`)
    now = new Date('2026-01-01T00:00:00Z')
    const partial = {
      config: {
        dsn: temp.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake',
        options: {
          evaluations: { maxCostPerRun: 1, maxCost: 2.5 },
          dispatcher: { machineId: 'm' }
        }
      },
      clock: { now: () => now }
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

  const evaluationsWith = (evaluate: EvaluationAgent['evaluate']) =>
    createEvaluations(context, { mergedChange: async () => change }, { evaluate })
  const answered = (cost: number) => async () => ({
    answer: { requirements: [], summary: 's' },
    cost,
    model: null
  })
  const outcome = async (id: string): Promise<TicketOutcome | undefined> =>
    (await context.tickets.outcomes(PERSON)).find(({ ticketId }) => ticketId === id)

  it('reserves the cap of each run at work, so parallel starts cannot pass the limit', async () => {
    let answer = (): void => {}
    const asked = new Promise<void>((resolve) => (answer = resolve))
    let agents = 0
    const evaluations = evaluationsWith(async () => {
      agents += 1
      await asked
      return answered(0.25)()
    })

    const runs = await Promise.all(['a', 'b', 'c'].map((id) => evaluations.start(PERSON, id)))
    expect(runs.map(({ status }) => status).sort()).toEqual(['over-budget', 'running', 'running'])
    answer()
    for (const id of ['a', 'b', 'c']) {
      await expect.poll(async () => (await outcome(id))?.evaluationRun?.status).not.toBe('running')
    }

    // $0.50 is spent, so one more run of at most $1 fits.
    expect((await evaluations.start(PERSON, 'd')).status).toBe('running')
    await expect.poll(async () => (await outcome('d'))?.evaluation?.costUsd).toBe(0.25)
    expect(agents).toBe(3)
    const [spend] = await context.db.query('SELECT sum(amount)::float8 AS total FROM spend')
    expect(spend).toEqual({ total: 0.75 })
  })

  it('counts a run that never said its cost at the cap, until it leaves the window', async () => {
    const evaluations = evaluationsWith(async () => {
      throw new HeadlessFailedError('killed', null)
    })
    for (const id of ['a', 'b']) {
      await evaluations.start(PERSON, id)
      await expect.poll(async () => (await outcome(id))?.evaluationRun?.status).toBe('failed')
    }
    expect((await evaluations.start(PERSON, 'c')).status).toBe('over-budget')
    expect((await outcome('c'))?.evaluationRun?.status).toBe('over-budget')

    now = new Date('2026-01-02T00:00:01Z')
    expect((await evaluations.start(PERSON, 'c')).status).toBe('running')
    await evaluations.stop()
  })
})
