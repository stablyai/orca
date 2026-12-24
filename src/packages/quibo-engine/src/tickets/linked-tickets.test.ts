import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createTicketService } from '.'

const PERSON: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const VIEWER: Actor = { ...PERSON, role: 'viewer' }

describe.skipIf(!process.env[TEST_DSN_ENV])('linked tickets', () => {
  let temp: TemporaryDatabase
  let context: EngineContext

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`
      INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner');
      INSERT INTO projects (id, name) VALUES ('web', 'Web'), ('api', 'API');
      INSERT INTO tickets (id, project_id, title) VALUES
        ('a', 'web', 'A'), ('b', 'api', 'B'), ('c', 'api', 'C'), ('d', 'web', 'D')`)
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

  const groups = async () =>
    Object.fromEntries(
      (await context.tickets.list(PERSON)).map(({ id, groupId }) => [id, groupId ?? null])
    )

  it('groups tickets, keeps groups apart and lets one leave', async () => {
    const { tickets } = context
    await tickets.link(PERSON, 'a', 'b')
    await tickets.link(PERSON, 'b', 'a')
    await tickets.link(PERSON, 'c', 'a')
    expect(await groups()).toEqual({ a: 'b', b: 'b', c: 'b', d: null })
    // Linking again changed nothing.
    expect((await tickets.get(PERSON, 'a')).version).toBe(2)

    await tickets.link(PERSON, 'd', 'a')
    await tickets.link(PERSON, 'd', null)
    expect(await groups()).toEqual({ a: 'b', b: 'b', c: 'b', d: null })
    await expect(tickets.link(PERSON, 'a', 'd')).rejects.toThrow('unlink it first')
    await expect(tickets.link(PERSON, 'a', 'a')).rejects.toThrow('itself')
    await expect(tickets.link(PERSON, 'a', 'none')).rejects.toMatchObject({ code: 'not-found' })
    await expect(tickets.link(VIEWER, 'd', 'a')).rejects.toMatchObject({ code: 'forbidden' })
    expect(await groups()).toEqual({ a: 'b', b: 'b', c: 'b', d: null })
  })
})
