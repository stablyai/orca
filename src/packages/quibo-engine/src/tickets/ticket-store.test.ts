import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext, type Role } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore, createMemberService, createTicketService } from '.'

const person = (role: Role, machineId: string | null = null): Actor => ({
  kind: 'person',
  memberId: null,
  machineId,
  role
})
const owner = person('owner')

describe.skipIf(!process.env[TEST_DSN_ENV])('ticket store', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let projectId: string

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    const at = new Date('2026-01-01T00:00:00Z')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ticket store reads only these members
    context = { db: temp.db, clock: { now: () => at } } as EngineContext
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    const project = { name: 'p', repo: null, folder: '/tmp/p' }
    projectId = (await context.members.addProject(owner, project)).id
  })
  afterEach(async () => {
    await temp.drop()
  })

  const eventTypes = async () => (await context.events.since(0)).map((event) => event.type)

  it('refuses control characters with a clear error but keeps multi-line bodies', async () => {
    const { tickets } = context
    const body = 'one\r\n\ttwo\n'
    const ticket = await tickets.create(owner, { projectId, title: 'a', body })
    expect(ticket.body).toBe(body)
    const invalid = { code: 'invalid', message: expect.stringContaining('control characters') }
    for (const bad of ['a\u0000b', 'a\u001bb']) {
      await expect(tickets.create(owner, { projectId, title: bad })).rejects.toMatchObject(invalid)
      await expect(tickets.update(owner, ticket.id, 1, { title: bad })).rejects.toMatchObject(
        invalid
      )
      await expect(tickets.update(owner, ticket.id, 1, { body: bad })).rejects.toMatchObject(
        invalid
      )
      await expect(tickets.comment(owner, ticket.id, bad)).rejects.toMatchObject(invalid)
    }
  })

  it('writes one event per change and none for a refused one', async () => {
    const { tickets } = context
    const ticket = await tickets.create(owner, { projectId, title: 'a' })
    const results = await Promise.allSettled([
      tickets.update(owner, ticket.id, 1, { title: 'b' }),
      tickets.update(owner, ticket.id, 1, { title: 'c' })
    ])
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'stale-version' }
    })
    expect((await tickets.get(owner, ticket.id)).version).toBe(2)
    await tickets.comment(owner, ticket.id, 'hi')
    expect(await eventTypes()).toEqual([
      'project.added',
      'ticket.created',
      'ticket.updated',
      'ticket.commented'
    ])
    await expect(temp.db.query(`UPDATE events SET type = 'x'`)).rejects.toThrow('append only')
    await expect(temp.db.query('DELETE FROM events')).rejects.toThrow('append only')
  })

  it('enforces roles', async () => {
    const { tickets, members } = context
    const ticket = await tickets.create(owner, { projectId, title: 'a' })
    const viewer = person('viewer')
    const runner = person('cloud-runner', 'cloud-1')
    const results = await Promise.allSettled([
      tickets.create(viewer, { projectId, title: 'b' }),
      tickets.comment(viewer, ticket.id, 'no'),
      tickets.get(runner, ticket.id),
      tickets.comment(runner, ticket.id, 'no'),
      members.add(person('member'), 'x', 'viewer'),
      members.add(person('admin'), 'x', 'owner'),
      members.add({ ...owner, kind: 'agent' }, 'x', 'admin')
    ])
    for (const result of results) {
      expect(result).toMatchObject({ reason: { code: 'forbidden' } })
    }
    expect(await tickets.list(runner)).toEqual([])
  })

  it('never loses the last owner, even when two demotions race', async () => {
    const { members } = context
    const first = await members.add(owner, 'a', 'owner')
    const second = await members.add(owner, 'b', 'owner')
    const results = await Promise.allSettled([
      members.setRole(owner, first.id, 'member'),
      members.setRole(owner, second.id, 'member')
    ])
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((await members.list(owner)).filter((member) => member.role === 'owner')).toHaveLength(1)
  })

  it('delivers events to subscribers only once committed', async () => {
    const seen: string[] = []
    const stop = context.events.subscribe((event) => seen.push(event.type))
    await context.events.since(0)
    const event = { ticketId: null, author: owner, data: {} }
    await expect(
      temp.db.transaction(async (tx) => {
        await context.events.append(tx, { ...event, type: 'rolled-back' })
        throw new Error('rollback')
      })
    ).rejects.toThrow('rollback')
    await context.events.append(temp.db, { ...event, type: 'committed' })
    await expect.poll(() => seen).toEqual(['committed'])
    stop()
  })
})
