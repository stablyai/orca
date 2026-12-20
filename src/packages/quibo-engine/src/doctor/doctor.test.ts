import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type DoctorAgent, type EngineContext, type Finding } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createTicketService } from '../tickets'
import { createDoctor } from '.'

describe.skipIf(!process.env[TEST_DSN_ENV])('doctor', () => {
  let temp: TemporaryDatabase
  let context: EngineContext

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO projects (id, name, repo) VALUES ('p', 'P', '/repo')`)
    await temp.db.query(
      `INSERT INTO tickets (id, project_id, title, body, status, priority, created_at, updated_at)
       VALUES ('t', 'p', 'Stuck', '', 'needs-owner', 0, now(), now())`
    )
    const partial = {
      config: { dsn: temp.dsn, host: '127.0.0.1', port: 0, runner: 'fake', options: {} },
      clock: { now: () => new Date('2026-01-01T00:00:00Z') }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    context = partial as unknown as EngineContext
    context.db = createDatabase(context)
    context.events = createEventStore(context)
    context.tickets = createTicketService(context)
  })

  afterEach(async () => {
    await context.db.close()
    await temp.drop()
  })

  const finding = (key: string): Finding => ({
    ticketId: 't',
    kind: 'agent-stuck',
    action: 'unclear',
    key,
    detail: 'No progress',
    sessionId: null
  })

  const ticket = () => temp.db.query('SELECT status, version, title FROM tickets')
  const runs = () => temp.db.query('SELECT case_key, state FROM doctor_runs ORDER BY case_key')

  it('cannot change the ticket, and runs once per case even when told at once', async () => {
    const before = await ticket()
    const refused: unknown[] = []
    let started = 0
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const agent: DoctorAgent = {
      async diagnose(_finding, engine) {
        started += 1
        for (const [method, args] of [
          ['tickets.update', ['t', 1, { status: 'done' }]],
          ['tickets.comment', ['t', 'hi']],
          ['tickets.create', [{ projectId: 'p', title: 'x', body: '' }]],
          ['recovery.cancel', ['t']],
          ['dispatcher.launch', ['t']]
        ] as const) {
          refused.push(await engine(method, [...args]).catch((error) => error.code))
        }
        await gate
        return { diagnosis: 'The agent stopped', proposal: 'Requeue it' }
      }
    }
    const doctor = createDoctor(context, agent)

    await Promise.all(['a', 'a', 'a', 'b'].map((key) => doctor.onUnclearCase(finding(key))))
    release()
    await doctor.stop()

    expect(started).toBe(1)
    expect(refused).toEqual(Array(5).fill('forbidden'))
    expect(await ticket()).toEqual(before)
    const comments = await temp.db.query('SELECT body FROM messages')
    expect(comments).toEqual([
      {
        body: 'Doctor diagnosis (agent-stuck)\n\nThe agent stopped\n\nProposed action: Requeue it'
      }
    ])
    expect(await runs()).toMatchObject([{ state: 'reported' }])
  })

  it('leaves the ticket in Needs Omar when it fails, and does not retry the case', async () => {
    const before = await ticket()
    let started = 0
    const doctor = createDoctor(context, {
      async diagnose() {
        started += 1
        throw new Error('model unavailable')
      }
    })

    await doctor.onUnclearCase(finding('a'))
    await expect.poll(runs).toEqual([{ case_key: 'a', state: 'failed' }])
    await doctor.onUnclearCase(finding('a'))
    await doctor.stop()

    expect(started).toBe(1)
    expect(await ticket()).toEqual(before)
  })

  it('caps runs across tickets, at once and per window, and says so on the refused one', async () => {
    let now = new Date('2026-01-01T00:00:00Z')
    context.clock = { now: () => now }
    context.config.options.doctor = { maxConcurrent: 2, maxPerWindow: 3, windowMinutes: 60 }
    await temp.db.query(
      `INSERT INTO tickets (id, project_id, title, body, status, priority, created_at, updated_at)
       SELECT id, 'p', 'Stuck', '', 'needs-owner', 0, now(), now() FROM unnest($1::text[]) AS id`,
      [['u', 'v', 'w', 'x']]
    )
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const doctor = createDoctor(context, {
      async diagnose() {
        await gate
        return { diagnosis: 'd', proposal: 'p' }
      }
    })
    const tell = (ticketId: string) => doctor.onUnclearCase({ ...finding('a'), ticketId })
    const states = () =>
      temp.db.query('SELECT state, count(*)::int AS n FROM doctor_runs GROUP BY state ORDER BY 1')

    await Promise.all(['t', 'u', 'v'].map(tell))
    expect(await states()).toEqual([
      { state: 'refused', n: 1 },
      { state: 'running', n: 2 }
    ])
    release()
    await expect.poll(states).toEqual([
      { state: 'refused', n: 1 },
      { state: 'reported', n: 2 }
    ])

    await tell('w')
    await tell('x')
    const refusals = await temp.db.query<{ body: string }>(
      `SELECT body FROM messages WHERE body LIKE 'Doctor not run%' ORDER BY body`
    )
    expect(refusals.map((row) => row.body)).toEqual([
      'Doctor not run (agent-stuck): 2 doctor runs may work at once. This case needs you.',
      'Doctor not run (agent-stuck): 3 doctor runs may start per 60 minutes. This case needs you.'
    ])

    // The refused runs did not use up the window, and the window passes.
    now = new Date('2026-01-01T01:00:01Z')
    await doctor.onUnclearCase({ ...finding('b'), ticketId: 'x' })
    await doctor.stop()
    expect(await temp.db.query(`SELECT state FROM doctor_runs WHERE case_key = 'b'`)).toEqual([
      { state: 'reported' }
    ])
  })
})
