import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineConfig, type MirroredTicket } from '../contracts'
import {
  createTemporaryDatabase,
  startNewTickets,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { prepareCentralCopy } from '../service/central-copy'
import { syncDatabases } from '../sync'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

const card = (key: string, extra: Partial<MirroredTicket> = {}): MirroredTicket => ({
  id: `page-${key}`,
  key,
  heldBy: null,
  title: `Ticket ${key}`,
  body: 'Notion: https://notion.example/card',
  projectId: 'p',
  priority: 0,
  workflowName: null,
  phase: 'queued',
  status: 'Not started',
  url: `https://notion.example/${key}`,
  pullRequests: [],
  createdAt: '2025-11-03T09:00:00.000Z',
  ...extra
})
const inHerdr = (key: string): MirroredTicket =>
  card(key, {
    heldBy: 'herdr',
    phase: 'verification',
    status: 'To test',
    pullRequests: [
      { repo: 'web', number: 7, url: null, state: 'open', ci: 'failing', review: 'changes' }
    ]
  })

describe.skipIf(!process.env[TEST_DSN_ENV])('tickets another tool keeps', () => {
  let temp: TemporaryDatabase
  let engine: Engine
  let config: EngineConfig
  const cleanUps: (() => Promise<unknown>)[] = []

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    // The worst case: agents may run here, and new tickets start by themselves.
    await startNewTickets(temp.db)
    await temp.db.query(`
      INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner');
      INSERT INTO projects (id, name) VALUES ('p', 'P');
      INSERT INTO workflows (name, steps) VALUES ('feature', '[]');
      INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
        VALUES ('m', 'owner', 'M', 'computer', true, now())`)
    config = {
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {
        dispatcher: { machineId: 'm', intervalMs: 20, minFreeDiskBytes: 0, minFreeMemoryBytes: 0 },
        fakeRunner: { default: { outcome: 'done' } }
      }
    }
    engine = createEngine(config)
    cleanUps.push(() => temp.drop())
  })

  afterEach(async () => {
    for (let cleanUp = cleanUps.pop(); cleanUp; cleanUp = cleanUps.pop()) {
      await cleanUp()
    }
  })

  const mirror = (tickets: MirroredTicket[], dryRun = false) =>
    engine.tickets.mirror(owner, { tickets, dryRun })
  const actions = async (tickets: MirroredTicket[], dryRun = false) =>
    (await mirror(tickets, dryRun)).map(({ action }) => action)
  const byKey = async (key: string) => {
    const found = (await engine.tickets.list(owner)).find(({ externalKey }) => externalKey === key)
    if (!found) {
      throw new Error(`No ${key}`)
    }
    return found
  }
  const everything = async () =>
    (
      await temp.db.query(
        `SELECT (SELECT jsonb_agg(t ORDER BY number) FROM tickets t) AS tickets,
           (SELECT count(*) FROM events) AS events, (SELECT count(*) FROM ticket_facts) AS facts`
      )
    )[0]

  it('creates each once, writes nothing in a dry run and follows what changed at the source', async () => {
    const empty = await everything()
    const all = [
      card('A-1', { workflowName: 'feature' }),
      card('A-2', { workflowName: 'not-here' }),
      inHerdr('A-3'),
      card('A-4', { heldBy: 'finished', phase: 'done', status: 'Deployed' })
    ]
    expect(await actions(all, true)).toEqual(['created', 'created', 'created', 'created'])
    expect(await everything()).toEqual(empty)

    expect((await mirror(all)).map(({ number }) => number)).toEqual([1, 2, 3, 4])
    const first = await everything()
    expect(await actions(all)).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged'])
    expect(await everything()).toEqual(first)

    expect(await byKey('A-1')).toMatchObject({
      status: 'open',
      awaitingLaunch: true,
      heldBy: null,
      workflowName: 'feature',
      externalId: 'page-A-1',
      facts: { sourceUrl: 'https://notion.example/A-1' }
    })
    expect(await byKey('A-2')).toMatchObject({ workflowName: null })
    expect(await byKey('A-3')).toMatchObject({
      status: 'open',
      heldBy: 'herdr',
      external: {
        phase: 'verification',
        status: 'To test',
        pullRequests: [{ ci: 'failing' }],
        createdAt: '2025-11-03T09:00:00.000Z'
      }
    })
    expect(await byKey('A-4')).toMatchObject({ status: 'done', heldBy: 'finished' })
    // It never ran here, so it says nothing about how the agents do.
    expect(await engine.tickets.outcomes(owner)).toEqual([])

    const moved = [
      card('A-1', { workflowName: 'feature', title: 'New title' }),
      { ...inHerdr('A-3'), heldBy: 'finished' as const, phase: 'done' as const }
    ]
    expect(await actions(moved)).toEqual(['updated', 'updated'])
    expect(await byKey('A-1')).toMatchObject({ number: 1, title: 'New title', status: 'open' })
    expect(await byKey('A-3')).toMatchObject({ number: 3, status: 'done', heldBy: 'finished' })
  })

  it('lets nothing start, approve or change a ticket that is worked on elsewhere', async () => {
    await mirror([inHerdr('A-1'), card('A-2', { heldBy: 'finished', phase: 'done' })])
    await engine.start()
    cleanUps.push(() => engine.stop())
    for (const key of ['A-1', 'A-2']) {
      const { id, version } = await byKey(key)
      const refused = { code: 'forbidden' }
      await expect(engine.dispatcher.launch(owner, id)).rejects.toMatchObject(refused)
      await expect(
        engine.dispatcher.launch(owner, id, { reopen: true, reason: 'again' })
      ).rejects.toMatchObject(refused)
      await expect(engine.claims.claim(owner, id, 'm')).rejects.toMatchObject(refused)
      await expect(engine.approvals.request(owner, id, 'spec')).rejects.toMatchObject(refused)
      await expect(engine.approvals.allowMachineOnce(owner, id, 'm')).rejects.toMatchObject(refused)
      await expect(
        engine.tickets.update(owner, id, version, { status: 'open' })
      ).rejects.toMatchObject(refused)

      // Straight in the database, as an engine that does not know these tickets would.
      for (const sql of [
        `UPDATE tickets SET awaiting_launch = false WHERE id = '${id}'`,
        `UPDATE tickets SET held_by = NULL WHERE id = '${id}'`,
        `UPDATE tickets SET status = 'running' WHERE id = '${id}'`,
        `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
         VALUES ('${id}', 'm', 'l', 1, now() + interval '1 hour')`,
        `INSERT INTO approvals (id, ticket_id, step) VALUES ('x', '${id}', 'spec')`,
        `INSERT INTO pending_launches (ticket_id) VALUES ('${id}')`,
        `INSERT INTO machine_allowances (ticket_id, machine_id, allowed_at) VALUES ('${id}', 'm', now())`
      ]) {
        await expect(temp.db.query(sql), sql).rejects.toMatchObject({ code: '42501' })
      }
      // Not even the sync itself can make one run.
      await expect(
        temp.db.transaction(async (tx) => {
          await tx.query(`SELECT set_config('quibo.mirroring', 'on', true)`)
          await tx.query(`UPDATE tickets SET awaiting_launch = false WHERE id = '${id}'`)
        })
      ).rejects.toMatchObject({ code: '23514' })
    }

    // The dispatcher is alive and starts Quibo's own ticket, and only that one.
    const own = await engine.tickets.create(owner, { projectId: 'p', title: 'Own' })
    await expect
      .poll(async () => (await engine.tickets.get(owner, own.id)).status, {
        timeout: 15_000,
        interval: 50
      })
      .toBe('done')
    const claimed = await temp.db.query(
      'SELECT DISTINCT ticket_id FROM events WHERE type LIKE $1',
      ['claim.%']
    )
    expect(claimed).toEqual([{ ticket_id: own.id }])
  })

  it('leaves a ticket alone once a person launched, closed or rewrote it', async () => {
    const all = [card('A-1'), card('A-2'), card('A-3')]
    await mirror(all)
    const [launched, closed, edited] = await Promise.all(['A-1', 'A-2', 'A-3'].map(byKey))
    await temp.db.query('UPDATE tickets SET awaiting_launch = false WHERE id = $1', [launched.id])
    await engine.claims.claim(owner, launched.id, 'm')
    await engine.tickets.update(owner, closed.id, closed.version, { status: 'cancelled' })
    await engine.tickets.update(owner, edited.id, edited.version, { body: 'Do it this way' })
    const running = await byKey('A-1')

    const moved = all.map((item) => ({
      ...inHerdr(item.key ?? ''),
      title: 'From the source'
    }))
    expect(await actions(moved)).toEqual(['kept', 'kept', 'updated'])
    expect(await byKey('A-1')).toMatchObject({
      title: 'Ticket A-1',
      status: running.status,
      version: running.version,
      heldBy: null,
      awaitingLaunch: false,
      external: { phase: 'verification' }
    })
    expect(await byKey('A-2')).toMatchObject({ status: 'cancelled', heldBy: null })
    expect(await byKey('A-3')).toMatchObject({ body: 'Do it this way', heldBy: 'herdr' })
  })

  it('takes over the ticket made from the same card, and reports what it cannot match', async () => {
    const made = await engine.tickets.create(owner, {
      projectId: 'p',
      title: 'Made by hand',
      sourceUrl: 'https://notion.example/A-1'
    })
    expect(await actions([card('A-1'), card('A-2')])).toEqual(['kept', 'created'])
    expect((await byKey('A-1')).id).toBe(made.id)
    expect(await actions([card('A-1', { id: 'page-A-2' })])).toEqual(['conflict'])
    await expect(mirror([card('A-5'), card('A-5')])).rejects.toMatchObject({ code: 'invalid' })
    const agent: Actor = { ...owner, kind: 'agent', machineId: 'm' }
    await expect(
      engine.tickets.mirror(agent, { tickets: [card('A-6')], dryRun: false })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('reaches a linked computer, which cannot change them either', async () => {
    const local = await createTemporaryDatabase()
    cleanUps.push(() => local.drop())
    await local.db.migrate()
    const linked = { ...config, dsn: local.dsn, centralDsn: temp.dsn }
    await prepareCentralCopy(local.db, linked, temp.dsn)
    const copy = createEngine(linked)
    await mirror([inHerdr('A-1')])
    await syncDatabases(local.db, temp.db)

    const [ticket] = await copy.tickets.list(owner)
    expect(ticket).toMatchObject({ externalKey: 'A-1', heldBy: 'herdr' })
    await expect(
      copy.tickets.update(owner, ticket.id, ticket.version, { title: 'Mine' })
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      copy.tickets.mirror(owner, { tickets: [card('A-9')], dryRun: false })
    ).rejects.toThrow('central')
    await mirror([{ ...inHerdr('A-1'), phase: 'deploy' }])
    await syncDatabases(local.db, temp.db)
    expect((await copy.tickets.list(owner))[0].external?.phase).toBe('deploy')
  })
})
