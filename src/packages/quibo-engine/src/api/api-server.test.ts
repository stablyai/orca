import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { TEST_DSN_ENV, type Actor, type TicketEvent } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { PROTOCOL_HEADER, PROTOCOL_VERSION, type StreamMessage } from './protocol'

const BUILD = { version: '1.4.214', commit: 'c'.repeat(40), builtAt: '2026-12-21T09:00:00.000Z' }

const engineActor: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('engine API', () => {
  let temp: TemporaryDatabase
  let engine: Engine
  let url: string
  let owner: string
  let cloud: string
  let cloudMachine: string
  const sockets: WebSocket[] = []

  const headers = (token?: string, protocol = PROTOCOL_VERSION): Record<string, string> => ({
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    [PROTOCOL_HEADER]: String(protocol)
  })
  const call = async (token: string, method: string, ...args: unknown[]) => {
    const response = await fetch(`${url}/rpc`, {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ method, args })
    })
    const body: { result?: { id: string } } = await response.json()
    return { status: response.status, ...body }
  }
  const addProject = async (): Promise<string> => {
    const made = await call(owner, 'members.addProject', { name: 'P', repoUrl: null })
    return made.result!.id
  }
  const stream = (token: string, since: number): { events: TicketEvent[]; socket: WebSocket } => {
    const socket = new WebSocket(`${url.replace('http', 'ws')}/events?since=${since}`, {
      headers: headers(token)
    })
    sockets.push(socket)
    const events: TicketEvent[] = []
    socket.on('message', (data) => {
      const message: StreamMessage = JSON.parse(String(data))
      if (message.type === 'event') {
        events.push(message.event)
      }
    })
    return { events, socket }
  }
  const refusal = (token?: string, query = ''): Promise<number | undefined> =>
    new Promise((resolve) => {
      const socket = new WebSocket(`${url.replace('http', 'ws')}/events${query}`, {
        headers: headers(token)
      })
      socket.on('unexpected-response', (request, response) => {
        resolve(response.statusCode)
        request.destroy()
      })
      socket.on('open', () => resolve(101))
      socket.on('error', () => {})
    })

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    engine = createEngine({
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {},
      build: BUILD
    })
    await engine.db.migrate()
    await startNewTickets(engine.db)
    const boss = await engine.members.add(engineActor, 'Owner', 'owner')
    const runner = await engine.members.add(engineActor, 'Cloud', 'cloud-runner')
    const person: Actor = { kind: 'person', memberId: boss.id, machineId: null, role: 'owner' }
    const laptop = await engine.machines.register(person, { name: 'laptop', kind: 'computer' })
    owner = (await engine.machines.issueToken(person, laptop.id)).token
    const box = await engine.machines.register(
      { ...person, memberId: runner.id, role: 'cloud-runner' },
      { name: 'box', kind: 'cloud' }
    )
    cloudMachine = box.id
    cloud = (await engine.machines.issueToken(engineActor, box.id)).token
    url = (await engine.api.listen()).url
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) {
      socket.terminate()
    }
    await engine.api.close()
    await engine.db.close()
    await temp.drop()
  })

  const allowCloud = (ticketId: string): Promise<unknown> =>
    engine.db.query(
      `INSERT INTO ticket_overrides (ticket_id, runner) VALUES ($1, '{"kind":"cloud-only"}')`,
      [ticketId]
    )

  it('answers 401 without a valid token and 426 to another protocol', async () => {
    for (const token of [undefined, 'qbm_wrong']) {
      for (const [path, method] of [
        ['/connect', 'GET'],
        ['/rpc', 'POST'],
        ['/nothing', 'GET']
      ]) {
        const response = await fetch(`${url}${path}`, { method, headers: headers(token) })
        expect(response.status, path).toBe(401)
      }
      expect(await refusal(token)).toBe(401)
    }
    const old = await fetch(`${url}/connect`, { headers: headers(owner, 0) })
    expect(old.status).toBe(426)
  })

  it('reports the build it runs on /connect', async () => {
    const response = await fetch(`${url}/connect`, { headers: headers(owner) })
    expect(await response.json()).toMatchObject({ protocol: PROTOCOL_VERSION, engine: BUILD })
  })

  it('refuses to listen on every interface', async () => {
    await engine.api.close()
    engine.config.host = '0.0.0.0'
    await expect(engine.api.listen()).rejects.toThrow('only listens')
  })

  it('lists a machine as connected only while its app follows the events', async () => {
    const connected = async (): Promise<unknown> => {
      const response = await fetch(`${url}/rpc`, {
        method: 'POST',
        headers: headers(owner),
        body: JSON.stringify({ method: 'machines.list', args: [] })
      })
      const { result }: { result: { name: string; connected: boolean }[] } = await response.json()
      return Object.fromEntries(result.map((machine) => [machine.name, machine.connected]))
    }
    expect(await connected()).toEqual({ laptop: false, box: false })
    const first = stream(owner, 0).socket
    const second = stream(owner, 0).socket
    await vi.waitFor(async () => {
      expect([first.readyState, second.readyState]).toEqual([WebSocket.OPEN, WebSocket.OPEN])
      expect(await connected()).toEqual({ laptop: true, box: false })
    })
    first.terminate()
    await new Promise((resolve) => first.once('close', resolve))
    expect(await connected()).toEqual({ laptop: true, box: false })
    second.terminate()
    await vi.waitFor(async () => expect(await connected()).toEqual({ laptop: false, box: false }))
  })

  it('remembers when an app without agents was last connected, apart from the heartbeat', async () => {
    const laptop = async () =>
      (await engine.machines.list(engineActor)).find(({ name }) => name === 'laptop')
    expect(await laptop()).toMatchObject({ lastSeenAt: null, lastConnectedAt: null })
    stream(owner, 0)
    await vi.waitFor(async () =>
      expect((await laptop())?.lastConnectedAt).toEqual(expect.any(String))
    )
    const opened = (await laptop())?.lastConnectedAt ?? ''
    // Stopping the engine counts as the last moment the app was there.
    await engine.api.close()
    const closed = (await laptop())?.lastConnectedAt ?? ''
    expect(Date.parse(closed)).toBeGreaterThan(Date.parse(opened))
    expect((await laptop())?.lastSeenAt).toBeNull()
  })

  it('exposes no method outside the allowlist', async () => {
    for (const method of ['claims.expired', 'db.query', 'tickets.constructor', '__proto__.x']) {
      expect((await call(owner, method)).status, method).toBe(404)
    }
  })

  it('streams to a cloud runner only tickets it holds, without gaps or repeats', async () => {
    const projectId = await addProject()
    const create = async (title: string): Promise<string> => {
      const made = await call(owner, 'tickets.create', { projectId, title })
      return made.result!.id
    }
    const mine = await create('mine')
    const other = await create('other')
    await engine.machines.setRunAgents(engineActor, cloudMachine, true)
    await allowCloud(mine)
    await call(cloud, 'claims.claim', mine, cloudMachine)

    const all = stream(owner, 0)
    const own = stream(cloud, 0)
    await call(owner, 'tickets.comment', other, 'secret')
    await call(owner, 'tickets.comment', mine, 'for the runner')

    const stored = await engine.events.since(0)
    await expect.poll(() => all.events.length).toBe(stored.length)
    expect(all.events.map((event) => event.sequence)).toEqual(stored.map((event) => event.sequence))
    const expected = stored.filter((event) => event.ticketId === mine)
    await expect.poll(() => own.events.length).toBe(expected.length)
    expect(own.events.every((event) => event.ticketId === mine)).toBe(true)
  })

  it('stops a runner that no longer holds the claim from writing', async () => {
    const projectId = await addProject()
    const made = await call(owner, 'tickets.create', { projectId, title: 'T' })
    const { id } = made.result!
    await engine.machines.setRunAgents(engineActor, cloudMachine, true)
    await allowCloud(id)
    await call(cloud, 'claims.claim', id, cloudMachine)
    expect((await call(cloud, 'tickets.comment', id, 'held')).status).toBe(200)
    await engine.db.query('UPDATE claims SET expires_at = $1', [new Date(0)])
    expect((await call(cloud, 'tickets.comment', id, 'lost')).status).toBe(409)
  })

  it('lets nobody hide a running agent or invent one by setting a status', async () => {
    const projectId = await addProject()
    const id = (await call(owner, 'tickets.create', { projectId, title: 'Held' })).result!.id
    const update = async (status: string) => {
      const { version } = await engine.tickets.get(engineActor, id)
      return (await call(owner, 'tickets.update', id, version, { status })).status
    }
    for (const status of ['running', 'stopping', 'needs-approval']) {
      expect(await update(status)).toBe(400)
    }
    const { version } = await engine.tickets.get(engineActor, id)
    await engine.tickets.update(engineActor, id, version, { status: 'running' })
    for (const status of ['cancelled', 'done', 'waiting', 'needs-owner']) {
      expect(await update(status)).toBe(400)
    }
    expect((await engine.tickets.get(engineActor, id)).status).toBe('running')
    expect(await update('open')).toBe(200)
  })

  it('refuses malformed arguments instead of failing on them', async () => {
    const projectId = await addProject()
    const made = await call(owner, 'tickets.create', { projectId, title: 'T' })
    const { id } = made.result!
    const malformed: [string, ...unknown[]][] = [
      ['claims.heartbeat', null],
      ['tickets.create', null],
      ['tickets.update', id, 1, null],
      ['tickets.update', id, 'x', { title: 'U' }]
    ]
    for (const [method, ...args] of malformed) {
      expect((await call(owner, method, ...args)).status, method).toBe(400)
    }
    expect(await refusal(owner, '?since=')).toBe(400)
    // Here null has a meaning: the ticket leaves its group.
    expect((await call(owner, 'tickets.link', id, null)).status).toBe(200)
  })
})
