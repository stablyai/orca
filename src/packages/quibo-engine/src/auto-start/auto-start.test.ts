import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineConfig, type Ticket } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { prepareCentralCopy } from '../service/central-copy'
import { syncDatabases } from '../sync'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const WAIT = { timeout: 15_000, interval: 50 }

describe.skipIf(!process.env[TEST_DSN_ENV])('tickets that wait for Launch', () => {
  let central: TemporaryDatabase
  const cleanUps: (() => Promise<unknown>)[] = []

  beforeEach(async () => {
    central = await createTemporaryDatabase()
    await central.db.migrate()
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    await central.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
  })

  afterEach(async () => {
    for (let cleanUp = cleanUps.pop(); cleanUp; cleanUp = cleanUps.pop()) {
      await cleanUp()
    }
    await central.drop()
  })

  /** An engine that may run agents, on the central database itself or on its own copy. */
  async function machine(id: string, linked: boolean): Promise<{ engine: Engine; dsn: string }> {
    const local = linked ? await createTemporaryDatabase() : central
    const config: EngineConfig = {
      dsn: local.dsn,
      ...(linked ? { centralDsn: central.dsn } : {}),
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {
        dispatcher: { machineId: id, intervalMs: 20, minFreeDiskBytes: 0, minFreeMemoryBytes: 0 },
        fakeRunner: { default: { outcome: 'done' } }
      }
    }
    if (linked) {
      cleanUps.push(local.drop)
      await local.db.migrate()
      await prepareCentralCopy(local.db, config, central.dsn)
    }
    await local.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ($1, 'owner', $1, 'computer', true, now())`,
      [id]
    )
    return { engine: createEngine(config), dsn: local.dsn }
  }

  const start = async (engine: Engine) => {
    await engine.start()
    cleanUps.push(() => engine.stop())
  }
  const fromTasks = (engine: Engine, title: string) =>
    engine.tickets.create(owner, { projectId: 'p', title, fromTasks: true })
  const reachesDone = (ticket: Ticket) =>
    expect
      .poll(
        async () =>
          (await central.db.query('SELECT status FROM tickets WHERE id = $1', [ticket.id]))[0]
            ?.status,
        WAIT
      )
      .toBe('done')
  const claimNumber = async (ticket: Ticket) =>
    (await central.db.query('SELECT claim_number FROM tickets WHERE id = $1', [ticket.id]))[0]
      .claim_number

  it.each([
    ['on the central database', false],
    ['on a synced copy', true]
  ])('claims a held ticket only once it is launched, %s', async (_where, linked) => {
    const first = await machine('one', linked)
    const held = await fromTasks(first.engine, 'held')
    const plain = await first.engine.tickets.create(owner, {
      projectId: 'p',
      title: 'from the CLI'
    })
    expect([held.awaitingLaunch, plain.awaitingLaunch]).toEqual([true, false])
    await start(first.engine)
    const other = await machine('two', true)
    await start(other.engine)

    // Both engines went through the whole queue: the ticket next to it is finished.
    await reachesDone(plain)
    await first.engine.autoStart.set(owner, true)
    const later = await fromTasks(first.engine, 'made with Auto-start on')
    await reachesDone(later)
    expect(await claimNumber(held)).toBe(0)
    await expect(first.engine.claims.claim(owner, held.id, 'one')).rejects.toThrow('Launch')
    // An engine from before the hold writes its claim without asking.
    await expect(
      central.db.query(
        `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
         VALUES ($1, 'one', 'l', 1, now() + interval '1 hour')`,
        [held.id]
      )
    ).rejects.toMatchObject({ code: '23514' })

    await first.engine.autoStart.set(owner, false)
    await first.engine.dispatcher.launch(owner, held.id)
    await reachesDone(held)

    // Reopened with Auto-start off, and an older copy says it is held: it still starts by itself.
    await central.db.query('UPDATE tickets SET awaiting_launch = true WHERE id = $1', [held.id])
    const { version } = await first.engine.tickets.get(owner, held.id)
    await expect.poll(async () => first.engine.dispatcher.isRunning(held.id), WAIT).toBe(false)
    await first.engine.tickets.update(owner, held.id, version, { status: 'open' })
    await expect.poll(() => claimNumber(held), WAIT).toBe(2)
    await reachesDone(held)
  })

  it('keeps a launch made offline when central still says held', async () => {
    const { engine, dsn } = await machine('one', true)
    cleanUps.push(() => engine.db.close())
    const ticket = await fromTasks(engine, 'held')
    await syncDatabases(engine.db, central.db)
    expect(await central.db.query('SELECT awaiting_launch FROM tickets')).toEqual([
      { awaiting_launch: true }
    ])
    const client = new Client({ connectionString: dsn })
    await client.connect()
    try {
      await client.query('UPDATE tickets SET awaiting_launch = false WHERE id = $1', [ticket.id])
    } finally {
      await client.end()
    }
    await central.db.query(`UPDATE tickets SET title = 'renamed there'`)
    await syncDatabases(engine.db, central.db)
    expect(await central.db.query('SELECT awaiting_launch, title FROM tickets')).toEqual([
      { awaiting_launch: false, title: 'renamed there' }
    ])
  })

  it('records who changed the setting, and refuses everyone who does not manage', async () => {
    const { engine } = await machine('one', false)
    cleanUps.push(() => engine.db.close())
    const admin = { ...owner, memberId: 'boss', role: 'admin' as const }
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('boss', 'B', 'admin')`)
    expect(await engine.autoStart.get(owner)).toEqual({ enabled: false })
    await engine.autoStart.set(admin, true)
    for (const actor of [
      { ...owner, role: 'viewer' as const },
      { ...owner, role: 'member' as const },
      { ...owner, kind: 'agent' as const }
    ]) {
      await expect(engine.autoStart.set(actor, false)).rejects.toMatchObject({ code: 'forbidden' })
    }
    expect(await engine.autoStart.get(owner)).toEqual({ enabled: true })
    const events = await central.db.query(
      `SELECT author->>'memberId' AS who, data FROM events WHERE type = 'auto-start.set'`
    )
    expect(events).toEqual([{ who: 'boss', data: { enabled: true } }])
  })
})
