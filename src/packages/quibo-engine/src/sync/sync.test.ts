import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createGoalService } from '../goals'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { linkLocalDatabase, syncDatabases } from '.'

const owner: Actor = { kind: 'person', memberId: null, machineId: null, role: 'owner' }

function services(temp: TemporaryDatabase): EngineContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tickets and members read only these
  const context = {
    db: temp.db,
    clock: { now: () => new Date('2026-01-01T00:00:00Z') }
  } as EngineContext
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  context.tickets = createTicketService(context)
  return context
}

describe.skipIf(!process.env[TEST_DSN_ENV])('sync between central and local', () => {
  const temps: TemporaryDatabase[] = []
  let central: EngineContext
  let local: EngineContext
  let projectId: string

  async function database(): Promise<EngineContext> {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    await temp.db.migrate()
    return services(temp)
  }
  const sync = () => syncDatabases(local.db, central.db)
  const newProject = (context: EngineContext, name: string) =>
    context.members.addProject(owner, { name, repo: null, folder: `/tmp/${name}` })

  beforeEach(async () => {
    central = await database()
    local = await database()
    projectId = (await newProject(central, 'p')).id
    await linkLocalDatabase(local.db, central.db)
    await sync()
  })
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((temp) => temp.drop()))
  })

  it('lets a machine write a ticket it has locked while a pull applies changes to it', async () => {
    const { id } = await central.tickets.create(owner, { projectId, title: 'start' })
    await sync()
    await central.tickets.update(owner, id, 1, { title: 'central title' })

    let pulled: Promise<unknown> | undefined
    await local.db.transaction(async (tx) => {
      await tx.query('SELECT 1 FROM tickets WHERE id = $1 FOR NO KEY UPDATE', [id])
      pulled = sync()
      await expect
        .poll(() => local.db.query('SELECT 1 FROM pg_locks WHERE NOT granted'))
        .not.toHaveLength(0)
      await tx.query('UPDATE tickets SET body = body WHERE id = $1', [id])
    })
    await pulled
  })

  it('pushes offline work once, keeping ids and taking central numbers', async () => {
    await central.tickets.create(owner, { projectId, title: 'on central' })
    const offline = await local.tickets.create(owner, { projectId, title: 'offline' })
    await local.tickets.comment(owner, offline.id, 'written offline')
    const queued = await local.db.query('SELECT * FROM outbox ORDER BY id')

    expect(await sync()).toMatchObject({ conflicts: [] })
    // A reply lost after central saved it: the same changes are sent again.
    for (const row of queued) {
      await local.db.query(
        `INSERT INTO outbox (change_id, table_name, old_row, new_row) VALUES ($1, $2, $3, $4)`,
        [row.change_id, row.table_name, row.old_row, row.new_row]
      )
    }
    await sync()

    for (const side of [central, local]) {
      expect((await side.tickets.get(owner, offline.id)).number).toBe(2)
      expect((await side.tickets.comments(owner, offline.id)).map((m) => m.body)).toEqual([
        'written offline'
      ])
      const tickets = await side.tickets.list(owner, {})
      expect(tickets.map((ticket) => ticket.title).sort()).toEqual(['offline', 'on central'])
      const events = await side.db.query('SELECT type FROM events WHERE ticket_id = $1', [
        offline.id
      ])
      expect(events.map((event) => event.type).sort()).toEqual([
        'ticket.commented',
        'ticket.created'
      ])
    }
    expect(await local.db.query('SELECT * FROM outbox')).toEqual([])
  })

  it('keeps edits to different fields and records the loser of the same field', async () => {
    const { id } = await central.tickets.create(owner, { projectId, title: 'start' })
    await sync()
    await central.tickets.update(owner, id, 1, { title: 'central title' })
    await local.tickets.update(owner, id, 1, { title: 'local title', body: 'local body' })

    const { conflicts } = await sync()

    expect(conflicts).toEqual([
      { ticketId: id, field: 'title', kept: 'central title', rejected: 'local title' }
    ])
    for (const side of [central, local]) {
      expect(await side.tickets.get(owner, id)).toMatchObject({
        title: 'central title',
        body: 'local body'
      })
      const saved = await side.db.query(`SELECT data FROM events WHERE type = 'ticket.conflict'`)
      expect(saved.map((event) => event.data)).toEqual([
        { field: 'title', kept: 'central title', rejected: 'local title' }
      ])
    }
  })

  it('agrees on tickets linked while offline on both sides', async () => {
    const web = await central.tickets.create(owner, { projectId, title: 'web' })
    await sync()
    const api = await local.tickets.create(owner, { projectId, title: 'api' })
    await local.tickets.link(owner, api.id, web.id)
    const emails = await central.tickets.create(owner, { projectId, title: 'emails' })
    await central.tickets.link(owner, emails.id, web.id)

    expect(await sync()).toMatchObject({ conflicts: [] })
    await sync()

    for (const side of [central, local]) {
      const tickets = await side.tickets.list(owner)
      expect(tickets.map(({ title, groupId }) => [title, groupId === web.id]).sort()).toEqual([
        ['api', true],
        ['emails', true],
        ['web', true]
      ])
    }
  })

  it('syncs goals, milestones and links both ways, keeping the first reading', async () => {
    const goals = (context: EngineContext) => createGoalService(context)
    const goal = {
      title: 'ship',
      metric: 'releases',
      target: 10,
      budget: 5,
      deadline: '2026-06-01T00:00:00Z'
    }
    const { id } = await goals(local).create(owner, goal)
    const first = await goals(local).addMilestone(owner, { goalId: id, title: 'first' })
    const ticket = await local.tickets.create(owner, { projectId, title: 'offline' })
    await goals(local).link(owner, first.id, ticket.id)

    expect(await sync()).toMatchObject({ conflicts: [] })
    const second = await goals(central).addMilestone(owner, { goalId: id, title: 'second' })
    await goals(central).link(owner, second.id, ticket.id)
    await goals(central).measure(owner, id, 4)
    await goals(local).measure(owner, id, 7)
    await goals(local).setClosed(owner, id, true)
    const { conflicts } = await sync()

    expect(conflicts).toEqual([
      { ticketId: null, goalId: id, field: 'current', kept: 4, rejected: 7 }
    ])
    for (const side of [central, local]) {
      expect(await goals(side).list(owner)).toMatchObject([
        {
          id,
          current: 4,
          closedAt: expect.any(String),
          milestones: [
            { title: 'first', ticketIds: [] },
            { title: 'second', ticketIds: [ticket.id] }
          ]
        }
      ])
      const saved = await side.db.query(`SELECT data FROM events WHERE type = 'goal.conflict'`)
      expect(saved.map((event) => event.data)).toEqual([
        { goalId: id, field: 'current', kept: 4, rejected: 7 }
      ])
    }
    expect(await local.db.query('SELECT * FROM outbox')).toEqual([])
  })

  it('copies the disabled flag of a workflow', async () => {
    const workflow = {
      name: 'nightly',
      steps: [{ name: 'run', needsApproval: false }],
      runner: { kind: 'local-only' as const },
      requiredSecrets: []
    }
    for (const disabled of [true, false]) {
      await createWorkflowService(central).save(owner, { ...workflow, disabled })
      await sync()
      expect(await createWorkflowService(local).get(owner, 'nightly')).toMatchObject({ disabled })
    }
  })

  it('never mixes organizations', async () => {
    const otherOrg = await database()
    await local.tickets.create(owner, { projectId, title: 'private' })

    await expect(syncDatabases(local.db, otherOrg.db)).rejects.toThrow()
    await expect(linkLocalDatabase(local.db, otherOrg.db)).rejects.toThrow()

    expect(await otherOrg.db.query('SELECT * FROM tickets')).toEqual([])
    expect(await local.db.query('SELECT * FROM outbox')).toHaveLength(2)
  })
})
