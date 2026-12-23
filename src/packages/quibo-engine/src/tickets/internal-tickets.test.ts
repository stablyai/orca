import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineConfig } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { prepareCentralCopy } from '../service/central-copy'
import { syncDatabases } from '../sync'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const WAIT = { timeout: 15_000, interval: 50 }
const STORED = 'SELECT title, internal, assigned_to, awaiting_launch FROM tickets ORDER BY title'

describe.skipIf(!process.env[TEST_DSN_ENV])('internal tickets', () => {
  let central: TemporaryDatabase
  const cleanUps: (() => Promise<unknown>)[] = []

  beforeEach(async () => {
    central = await createTemporaryDatabase()
    await central.db.migrate()
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    await central.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (let cleanUp = cleanUps.pop(); cleanUp; cleanUp = cleanUps.pop()) {
      await cleanUp()
    }
    await central.drop()
  })

  /** An engine that may run agents, on its own copy of the central database. */
  async function computer(id: string): Promise<Engine> {
    const local = await createTemporaryDatabase()
    cleanUps.push(local.drop)
    const config: EngineConfig = {
      dsn: local.dsn,
      centralDsn: central.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {
        dispatcher: { machineId: id, intervalMs: 20, minFreeDiskBytes: 0, minFreeMemoryBytes: 0 },
        fakeRunner: { default: { outcome: 'done' } }
      }
    }
    await local.db.migrate()
    await prepareCentralCopy(local.db, config, central.dsn)
    await local.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ($1, 'owner', $1, 'computer', true, now())`,
      [id]
    )
    return createEngine(config)
  }

  it('reaches every computer as it was made, next to tickets an older version queued', async () => {
    const one = await computer('one')
    const two = await computer('two')
    cleanUps.push(
      () => one.db.close(),
      () => two.db.close()
    )
    await one.tickets.create(owner, { projectId: 'p', title: 'a queued before the update' })
    await one.db.query(
      `UPDATE outbox SET new_row = new_row - 'internal' - 'assigned_to' WHERE table_name = 'tickets'`
    )
    const made = await one.tickets.createInternal(owner, {
      projectId: 'p',
      title: 'b for security',
      assignedTo: 'security'
    })
    expect(made).toMatchObject({ internal: true, assignedTo: 'security', awaitingLaunch: true })

    await syncDatabases(one.db, central.db)
    await syncDatabases(two.db, central.db)

    const everywhere = [
      { title: 'a queued before the update', internal: false, assigned_to: null },
      { title: 'b for security', internal: true, assigned_to: 'security' }
    ].map((ticket) => ({ ...ticket, awaiting_launch: true }))
    for (const db of [central.db, one.db, two.db]) {
      expect(await db.query(STORED)).toEqual(everywhere)
    }
  })

  it('is not started by its agent, and is never sent to Notion', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    const engine = await computer('one')
    await engine.start()
    cleanUps.push(() => engine.stop())
    const ticket = await engine.tickets.createInternal(owner, {
      projectId: 'p',
      title: 'for the lead',
      assignedTo: 'lead'
    })
    const status = async (id: string) =>
      (await central.db.query('SELECT status FROM tickets WHERE id = $1', [id]))[0]?.status

    // The queue was worked through: a later ticket is finished.
    await engine.autoStart.set(owner, true)
    const later = await engine.tickets.create(owner, { projectId: 'p', title: 'later' })
    await expect.poll(() => status(later.id), WAIT).toBe('done')
    expect(await engine.tickets.get(owner, ticket.id)).toMatchObject({
      status: 'open',
      awaitingLaunch: true
    })
    await engine.dispatcher.launch(owner, ticket.id)
    await expect.poll(() => status(ticket.id), WAIT).toBe('done')

    expect(fetched.mock.calls.filter(([url]) => String(url).includes('notion'))).toEqual([])
    expect(await central.db.query('SELECT source_url FROM ticket_facts')).not.toContainEqual({
      source_url: expect.any(String)
    })
  })

  it('refuses a link to a card, an unknown agent, and an agent on another ticket', async () => {
    const engine = await computer('one')
    cleanUps.push(() => engine.db.close())
    const internal = { projectId: 'p', title: 'T', assignedTo: 'lead' as const }
    const linked = { ...internal, sourceUrl: 'https://www.notion.so/card' }
    await expect(engine.tickets.createInternal(owner, linked)).rejects.toThrow('source')
    await expect(
      // @ts-expect-error callers reach this over the wire
      engine.tickets.createInternal(owner, { ...internal, assignedTo: 'tester' })
    ).rejects.toThrow('lead, architect, security')
    await expect(
      engine.tickets.createInternal({ ...owner, role: 'viewer' }, internal)
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      central.db.query(
        `INSERT INTO tickets (id, project_id, title, assigned_to) VALUES ('x', 'p', 'X', 'lead')`
      )
    ).rejects.toMatchObject({ code: '23514' })
    expect(await engine.tickets.list(owner)).toEqual([])
  })
})
