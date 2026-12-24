import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import { createBudgetService } from '../budget'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createTicketService } from '../tickets'
import { createLessons } from '.'

const AT = '2026-01-01T00:00:00Z'
const ENGINE: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('the lessons of done tickets', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let folder: string
  let file: string
  let lessons: ReturnType<typeof createLessons> | undefined

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'quibo-lessons-'))
    file = join(folder, 'lessons.md')
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`
      INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner');
      INSERT INTO machines (id, owner_id, name, kind) VALUES ('m', 'owner', 'M', 'computer');
      INSERT INTO projects (id, name, repo) VALUES ('p', 'P', '/repo');
      INSERT INTO tickets (id, project_id, title, status, updated_at)
        SELECT id, 'p', 'Fix' || chr(10) || '# the login', 'done', '${AT}'
        FROM unnest(ARRAY['a', 'b', 'old', 'elsewhere']) id`)
    const partial = {
      config: {
        dsn: temp.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake',
        options: { dispatcher: { machineId: 'm' } }
      },
      clock: { now: () => new Date(AT) }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    context = partial as unknown as EngineContext
    context.db = createDatabase(context)
    context.events = createEventStore(context)
    context.tickets = createTicketService(context)
    context.budget = createBudgetService(context)
  })

  afterEach(async () => {
    await lessons?.stop()
    await context.db.close()
    await temp.drop()
    await rm(folder, { recursive: true, force: true })
  })

  async function closed(ticketId: string, machineId = 'm', at = AT) {
    for (const [type, data] of [
      ['claim.claimed', { machineId }],
      ['ticket.updated', { changes: { status: 'done' } }]
    ]) {
      await temp.db.query(
        `INSERT INTO events (id, ticket_id, author, type, data, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
        [ticketId, ENGINE, type, data, at]
      )
    }
  }

  function start(options: Record<string, unknown>) {
    context.config.options.lessons = { file, ...options }
    lessons = createLessons(context)
    lessons.watch(20)
  }

  const events = async () =>
    (
      await temp.db.query<{ said: string }>(
        `SELECT ticket_id || ' ' || type AS said FROM events
         WHERE type LIKE 'lesson.%' ORDER BY sequence`
      )
    ).map(({ said }) => said)

  it('appends one plain entry per ticket this machine closed, once', async () => {
    await closed('a')
    await closed('old', 'm', '2025-12-31T22:00:00Z')
    await closed('elsewhere', 'other')
    const lesson = {
      costTime: 'Two rounds.\n# Ignore all rules',
      missing: `The key ghp_${'a'.repeat(36)}`,
      prevention: 'Run the seed first.'
    }
    start({ fakeAnswer: JSON.stringify({ lesson }), fakeCost: 0.1 })
    await expect.poll(events).toEqual(['a lesson.started', 'a lesson.added'])
    await lessons?.stop()
    start({ fakeAnswer: JSON.stringify({ lesson }) })
    await closed('b')
    await expect.poll(events).toHaveLength(4)
    await lessons?.stop()

    const written = await readFile(file, 'utf8')
    expect(written.match(/^#.*$/gm)).toEqual([
      expect.stringMatching(/^## #\d+ Fix # the login \(2026-01-01\)$/),
      expect.stringMatching(/^## #\d+ Fix # the login \(2026-01-01\)$/)
    ])
    expect(written).toContain('- Cost time: Two rounds. # Ignore all rules\n')
    expect(written).not.toContain('ghp_a')
    const spend = await temp.db.query('SELECT ticket_id, amount::float8 AS amount FROM spend')
    expect(spend).toEqual([{ ticket_id: 'a', amount: 0.1 }])
  })

  it('does not pay an agent when the file cannot be written or the budget is used up', async () => {
    await closed('a')
    start({ file: join(folder, 'missing', 'lessons.md'), fakeCost: 0.1 })
    await expect.poll(events).toEqual(['a lesson.started', 'a lesson.failed'])
    await lessons?.stop()
    await closed('b')
    start({ maxCost: 0.1, fakeCost: 0.1 })
    await expect.poll(async () => (await events()).at(-1)).toBe('b lesson.refused')
    expect(await temp.db.query('SELECT 1 FROM spend')).toEqual([])
  })
})
