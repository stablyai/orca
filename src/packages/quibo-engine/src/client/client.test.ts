import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineConfig } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { createEngineClient, parseMachine } from '.'

describe('parseMachine', () => {
  it('reads a cap an older engine leaves out, or a malformed one, as null', () => {
    const old = { id: 'm', name: 'mini' }
    expect(parseMachine(old)).toEqual({ id: 'm', name: 'mini', maxConcurrent: null })
    expect(parseMachine({ ...old, maxConcurrent: 0 })).toMatchObject({ maxConcurrent: null })
    expect(parseMachine({ ...old, maxConcurrent: '4' })).toMatchObject({ maxConcurrent: null })
    expect(parseMachine({ ...old, maxConcurrent: 4 })).toMatchObject({ maxConcurrent: 4 })
  })
})

const engineActor: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('engine client', () => {
  let temp: TemporaryDatabase
  let engine: Engine
  let config: EngineConfig
  let url: string
  let token: string
  let person: Actor
  let projectId: string

  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    config = { dsn: temp.dsn, host: '127.0.0.1', port: 0, runner: 'fake', options: {} }
    engine = createEngine(config)
    await engine.db.migrate()
    const boss = await engine.members.add(engineActor, 'Owner', 'owner')
    person = { kind: 'person', memberId: boss.id, machineId: null, role: 'owner' }
    const laptop = await engine.machines.register(person, { name: 'laptop', kind: 'computer' })
    token = (await engine.machines.issueToken(person, laptop.id)).token
    projectId = (await engine.members.addProject(person, { name: 'P', repo: null, folder: null }))
      .id
    url = (await engine.api.listen()).url
    // Restarting must come back on the same address.
    config.port = Number(new URL(url).port)
  })

  afterAll(async () => {
    await engine?.api.close()
    await engine?.db.close()
    await temp?.drop()
  })

  // Long timeout: waits out a real server restart and the client's backoff.
  it('refuses changes while offline, queues nothing, and resumes each event once', async () => {
    const client = createEngineClient({ url, token, version: '1.0.0' })
    const titles: unknown[] = []
    client.onEvent((event) => titles.push(event.ticketId))
    await expect(client.tickets.list()).rejects.toMatchObject({ code: 'offline' })
    await client.connect()
    const before = await client.tickets.create({ projectId, title: 'before' })
    await vi.waitFor(() => expect(titles).toEqual([before.id]), 5_000)

    await engine.api.close()
    await vi.waitFor(() => expect(client.state()).toBe('offline'), 5_000)
    await expect(client.tickets.create({ projectId, title: 'refused' })).rejects.toMatchObject({
      code: 'offline'
    })
    const missed = await engine.tickets.create(person, { projectId, title: 'missed' })

    await engine.api.listen()
    await vi.waitFor(() => expect(client.state()).toBe('online'), 15_000)
    await vi.waitFor(() => expect(titles).toEqual([before.id, missed.id]), 5_000)
    const stored = await client.tickets.list()
    expect(stored.map((ticket) => ticket.title).sort()).toEqual(['before', 'missed'])
    client.close()
  }, 30_000)

  it('says a refused token was refused rather than that the engine is offline', async () => {
    const client = createEngineClient({ url, token: 'not-a-token', version: '1.0.0' })
    await expect(client.connect()).rejects.toMatchObject({ code: 'unauthorized' })
    // Checking again must not fall back to looking offline.
    const again = expect(client.connect()).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(client.tickets.list()).rejects.toMatchObject({
      code: 'unauthorized',
      message: expect.stringContaining('token issue')
    })
    await again
    expect(client.state()).toBe('unauthorized')
    client.close()
  })

  it('serves each machine’s reported dispatcher cap, null where none was reported', async () => {
    const [laptop] = await engine.machines.list(person)
    const quiet = await engine.machines.register(person, { name: 'quiet', kind: 'computer' })
    await engine.machines.seen(engineActor, laptop!.id, { maxConcurrent: 4 })
    // A heartbeat that leaves the cap out keeps the one reported before.
    await engine.machines.seen(engineActor, laptop!.id, { blockedReason: null })
    const client = createEngineClient({ url, token, version: '1.0.0' })
    await client.connect()
    const served = await client.machines.list()
    expect(served.find((machine) => machine.id === laptop!.id)?.maxConcurrent).toBe(4)
    expect(served.find((machine) => machine.id === quiet.id)?.maxConcurrent).toBeNull()
    client.close()
  })
})
