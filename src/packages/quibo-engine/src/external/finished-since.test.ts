import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type MirroredTicket } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { parseDay, withoutOldFinished } from './finished-since'
import type { NotionCard } from './notion-cards'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

const ticket = (id: string | null, key: string, finished = true): MirroredTicket => ({
  id,
  key,
  heldBy: finished ? 'finished' : 'herdr',
  phase: finished ? 'done' : 'review',
  status: finished ? 'Deployed' : 'Review',
  title: key,
  body: '',
  projectId: 'p',
  priority: 0,
  workflowName: null,
  url: null,
  pullRequests: [],
  createdAt: null
})
const card = (id: string, finishedAt: string): NotionCard => ({
  id,
  key: null,
  title: id,
  status: null,
  priority: null,
  url: null,
  createdAt: null,
  finishedAt,
  hasCompletedDate: !finishedAt.includes('T')
})

describe.skipIf(!process.env[TEST_DSN_ENV])('leaving out tickets finished long ago', () => {
  let temp: TemporaryDatabase
  let engine: Engine

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`
      INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner');
      INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    engine = createEngine({
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {}
    })
  })
  afterEach(async () => {
    await engine.db.close()
    await temp.drop()
  })

  const mirror = (tickets: MirroredTicket[], dryRun: boolean) =>
    engine.tickets.mirror(owner, { tickets, dryRun })

  it('skips only what is new, and never an open ticket', async () => {
    // Open when it was brought in, and by now finished long ago.
    await mirror([ticket('known', 'AB-1', false)], false)
    const found = [
      ticket('known', 'AB-1'),
      ticket('old', 'AB-2'),
      ticket('same-day', 'AB-3'),
      ticket('moment', 'AB-4'),
      ticket('early-moment', 'AB-5'),
      ticket(null, 'AB-6'),
      ticket('page-of-herdr', 'AB-7'),
      ticket('old-but-open', 'AB-8', false)
    ]
    const cards = [
      card('known', '2020-01-01'),
      card('old', '2026-03-09'),
      card('same-day', '2026-03-10'),
      card('moment', new Date('2026-03-10T00:00:00').toISOString()),
      card('early-moment', new Date('2026-03-09T23:59:59').toISOString()),
      card('old-but-open', '2020-01-01')
    ]
    const choose = () =>
      withoutOldFinished(found, cards, '2026-03-10', (tickets) => mirror(tickets, true))

    const first = await choose()
    const { tickets, skipped } = first
    expect(tickets.map(({ key }) => key)).toEqual(['AB-1', 'AB-3', 'AB-4', 'AB-8'])
    expect(skipped).toEqual({ old: 2, undated: 2 })
    expect(first.byLastEdit).toBe(2)
    const applied = await mirror(tickets, false)
    expect(applied.map(({ action }) => action)).toEqual([
      'updated',
      'created',
      'created',
      'created'
    ])

    const again = await choose()
    expect(again).toEqual(first)
    const second = await mirror(again.tickets, false)
    expect(second.every(({ action }) => action === 'unchanged')).toBe(true)
  })

  it('takes only a real day', () => {
    expect(parseDay('2026-03-10')).toBe('2026-03-10')
    for (const wrong of ['2026-02-30', '10-03-2026', '2026-3-1', '14', '']) {
      expect(() => parseDay(wrong)).toThrow('YYYY-MM-DD')
    }
  })
})
