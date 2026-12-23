import net from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_DSN_ENV, type Actor, type RunOutcome, type Ticket } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { prepareCentralCopy } from '../service/central-copy'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const WAIT = { timeout: 20_000, interval: 100 }

/** A TCP relay to the central database, so one machine can lose its network. */
async function createLink(targetPort: number) {
  const sockets = new Set<net.Socket>()
  let online = true
  const server = net.createServer((client) => {
    if (!online) {
      client.destroy()
      return
    }
    const upstream = net.connect(targetPort, '127.0.0.1')
    for (const [from, to] of [
      [client, upstream],
      [upstream, client]
    ]) {
      sockets.add(from)
      from.pipe(to)
      from.on('error', () => to.destroy())
      from.on('close', () => {
        sockets.delete(from)
        to.destroy()
      })
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('link is not listening on TCP')
  }
  return {
    port: address.port,
    cut: () => {
      online = false
      sockets.forEach((socket) => socket.destroy())
    },
    restore: () => {
      online = true
    },
    close: () => {
      sockets.forEach((socket) => socket.destroy())
      server.close()
    }
  }
}

type Run = { ticketId: string; finish: () => void; stopped: boolean }

async function createMachine(id: string, central: TemporaryDatabase) {
  const url = new URL(central.dsn)
  const link = await createLink(Number(url.port || 5432))
  url.hostname = '127.0.0.1'
  url.port = String(link.port)
  const local = await createTemporaryDatabase()
  await local.db.migrate()
  const config = {
    dsn: local.dsn,
    centralDsn: url.toString(),
    host: '127.0.0.1',
    port: 0,
    runner: 'fake' as const,
    options: {
      dispatcher: { machineId: id, intervalMs: 100, maxConcurrent: 10 },
      // Faster than sync, so recovery meets copies that are behind.
      recovery: { intervalMs: 50 },
      // Its agents count as live until they end.
      fakeRunner: { default: { outcome: 'hang' as const } }
    }
  }
  await prepareCentralCopy(local.db, config, config.centralDsn)
  await local.db.query(
    `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
     VALUES ($1, 'owner', $1, 'computer', true, now())`,
    [id]
  )
  const engine: Engine = createEngine(config)
  const runs: Run[] = []
  // Agents end only when the test says so.
  const outcomes = new Map<string, Promise<RunOutcome>>()
  const { start, stop } = engine.runner
  const stops = new Map<string, () => void>()
  engine.runner.start = async (request) => {
    const session = await start(request)
    outcomes.set(
      session.id,
      new Promise((resolve) => {
        const run = {
          ticketId: request.ticket.id,
          stopped: false,
          finish: () => {
            resolve({ kind: 'done', cost: 0, summary: `done on ${id}` })
            void stop(session)
          }
        }
        runs.push(run)
        stops.set(session.id, () => {
          run.stopped = true
          resolve({ kind: 'crash', cost: 0, reason: 'stopped' })
        })
      })
    )
    return session
  }
  engine.runner.stop = async (session) => {
    await stop(session)
    stops.get(session.id)?.()
  }
  engine.runner.outcome = (session) => outcomes.get(session.id)!
  return { engine, local, link, runs }
}

type TestMachine = Awaited<ReturnType<typeof createMachine>>

describe.skipIf(!process.env[TEST_DSN_ENV])('two engines and one central database', () => {
  let central: TemporaryDatabase
  let a: TestMachine
  let b: TestMachine

  beforeEach(async () => {
    central = await createTemporaryDatabase()
    await central.db.migrate()
    await startNewTickets(central.db)
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    await central.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    a = await createMachine('a', central)
    b = await createMachine('b', central)
  }, 60_000)

  afterEach(async () => {
    for (const machine of [a, b]) {
      machine.link.restore()
      // Ending one step can start the next, so keep ending them until the engine stops.
      const ending = setInterval(() => machine.runs.forEach((run) => run.finish()), 100)
      await machine.engine.stop()
      clearInterval(ending)
      machine.link.close()
      await machine.local.drop()
    }
    await central.drop()
  }, 60_000)

  const centralTicket = async (id: string) => {
    const [row] = await central.db.query<{
      status: string
      claim_number: string
      body: string
      reason: string
    }>('SELECT status, claim_number, body, reason FROM tickets WHERE id = $1', [id])
    return row
  }
  const holders = async (id: string) =>
    (await central.db.query('SELECT machine_id FROM claims WHERE ticket_id = $1', [id])).map(
      (row) => row.machine_id
    )
  const sees = (machine: TestMachine, id: string, expected: Partial<Ticket>) =>
    vi.waitFor(
      async () => expect(await machine.engine.tickets.get(owner, id)).toMatchObject(expected),
      WAIT
    )
  const pulledTakeover = (machine: TestMachine) =>
    vi.waitFor(async () => {
      const [row] = await machine.local.db.query('SELECT claim_number FROM tickets')
      expect(Number(row?.claim_number)).toBe(2)
    }, WAIT)
  const newTicket = async (machine: TestMachine, workflowName?: string) =>
    (await machine.engine.tickets.create(owner, { projectId: 'p', title: 'T', workflowName })).id

  // Several real dispatch, lease and sync rounds against Postgres.
  it('never runs a ticket twice, including launches made offline', async () => {
    await a.engine.start()
    await b.engine.start()
    const shared = await Promise.all([1, 2, 3, 4].map(() => newTicket(a)))
    await vi.waitFor(() => expect(a.runs.length + b.runs.length).toBe(4), WAIT)

    a.link.cut()
    const offline = await newTicket(a)
    await a.engine.dispatcher.launch(owner, offline)
    expect(a.runs.some((run) => run.ticketId === offline)).toBe(false)
    a.link.restore()

    await vi.waitFor(async () => expect(await holders(offline)).toHaveLength(1), WAIT)
    await vi.waitFor(() => expect(a.runs.length + b.runs.length).toBe(5), WAIT)
    const started = [...a.runs, ...b.runs].map((run) => run.ticketId)
    expect(started.sort()).toEqual([...shared, offline].sort())
  }, 90_000)

  // Several real dispatch, lease and sync rounds against Postgres.
  it('leaves a finished ticket alone while the other machine still sees it running', async () => {
    await a.engine.start()
    const id = await newTicket(a)
    await vi.waitFor(() => expect(a.runs).toHaveLength(1), WAIT)
    await b.engine.start()
    await sees(b, id, { status: 'running' })
    a.runs[0]!.finish()
    await sees(b, id, { status: 'done' })

    await vi.waitFor(
      async () => expect(await b.engine.dispatcher.waitingToSync(owner)).toBe(0),
      WAIT
    )
    expect(
      await central.db.query(`SELECT data FROM events WHERE type = 'ticket.conflict'`)
    ).toEqual([])
  }, 90_000)

  /** A runs a ticket, drops offline past its lease, and B takes the ticket over. */
  const takenOver = async (workflowName?: string) => {
    await a.engine.start()
    if (workflowName) {
      await vi.waitFor(() => a.engine.workflows.get(owner, workflowName), WAIT)
    }
    const id = await newTicket(a, workflowName)
    await vi.waitFor(() => expect(a.runs).toHaveLength(1), WAIT)
    await vi.waitFor(async () => expect((await centralTicket(id))?.status).toBe('running'), WAIT)

    a.link.cut()
    await central.db.query(`UPDATE claims SET expires_at = now() - interval '1 second'`)
    await b.engine.start()
    // B requeues the abandoned ticket by itself and takes it.
    await vi.waitFor(() => expect(b.runs).toHaveLength(1), WAIT)
    await vi.waitFor(async () => expect((await centralTicket(id))?.status).toBe('running'), WAIT)
    return id
  }

  const expectBStillOwns = async (id: string) => {
    expect(await centralTicket(id)).toMatchObject({ status: 'running', claim_number: 2 })
    expect(await holders(id)).toEqual(['b'])
    expect(b.runs).toHaveLength(1)
    expect(a.runs).toHaveLength(1)
  }

  // Several real dispatch, lease and sync rounds against Postgres.
  it('refuses the result an outrun machine recorded offline, and keeps its notes', async () => {
    const id = await takenOver()
    const ticket = await a.engine.tickets.get(owner, id)
    await a.engine.tickets.update(owner, id, ticket.version, { body: 'offline notes' })
    a.runs[0]!.finish()
    await sees(a, id, { status: 'done' })

    a.link.restore()
    await pulledTakeover(a)
    await sees(a, id, { status: 'running' })
    await vi.waitFor(
      async () => expect((await centralTicket(id))?.body).toBe('offline notes'),
      WAIT
    )
    await expectBStillOwns(id)

    await vi.waitFor(async () => expect(await conflicts()).not.toEqual([]), WAIT)
    b.runs[0]!.finish()
    for (const machine of [a, b]) {
      await sees(machine, id, { status: 'needs-owner' })
    }
    expect((await centralTicket(id))?.reason).toContain('while one was offline')
  }, 90_000)

  // Several real dispatch, lease and sync rounds against Postgres.
  it('refuses the result of a run that ends after its machine saw the takeover', async () => {
    const steps = ['first', 'second'].map((name) => ({ name, needsApproval: false }))
    await central.db.query(
      `INSERT INTO workflows (name, steps, runner, required_secrets)
       VALUES ('two-steps', $1, '{"kind":"any"}', '{}')`,
      [JSON.stringify(steps)]
    )
    const id = await takenOver('two-steps')
    a.link.restore()
    await pulledTakeover(a)
    a.runs[0]!.finish()
    await a.engine.dispatcher.stop()
    await vi.waitFor(
      async () => expect(await a.engine.dispatcher.waitingToSync(owner)).toBe(0),
      WAIT
    )
    await expectBStillOwns(id)
    await sees(a, id, { status: 'running' })

    await vi.waitFor(async () => expect(await conflicts()).not.toEqual([]), WAIT)
    b.runs[0]!.finish()
    await vi.waitFor(() => expect(b.runs).toHaveLength(2), WAIT)
    b.runs[1]!.finish()
    for (const machine of [a, b]) {
      await sees(machine, id, { status: 'needs-owner' })
    }
    expect((await centralTicket(id))?.reason).toContain('while one was offline')
  }, 90_000)

  /** A claims a ticket before B starts, so B is the other machine. */
  const runningOnA = async () => {
    await a.engine.start()
    const id = await newTicket(a)
    await vi.waitFor(() => expect(a.runs).toHaveLength(1), WAIT)
    await b.engine.start()
    await sees(b, id, { status: 'running' })
    return id
  }
  /** A reopened ticket may be picked up by either machine. */
  const rerun = async () => {
    await vi.waitFor(() => expect(a.runs.length + b.runs.length).toBe(2), WAIT)
    return [...a.runs, ...b.runs][1]!
  }
  const settlesAs = async (id: string, status: Ticket['status']) => {
    await vi.waitFor(async () => {
      expect((await centralTicket(id))?.status).toBe(status)
      expect(await holders(id)).toEqual([])
    }, WAIT)
    await sees(a, id, { status })
    await sees(b, id, { status })
  }
  const conflicts = () => central.db.query(`SELECT data FROM events WHERE type = 'ticket.conflict'`)

  // Several real dispatch, lease and sync rounds against Postgres.
  it.each(['cancel', 'remove'] as const)(
    'stops the run on one machine when the other does %s',
    async (action) => {
      const id = await runningOnA()
      await b.engine.recovery[action](owner, id)
      await settlesAs(id, 'cancelled')
      expect(a.runs).toMatchObject([{ stopped: true }])
      expect(await conflicts()).toEqual([])
    },
    90_000
  )

  // Several real dispatch, lease and sync rounds against Postgres.
  it('stops the run and runs the ticket afresh when the other machine reopens it', async () => {
    const id = await runningOnA()
    const ticket = await b.engine.tickets.get(owner, id)
    await b.engine.tickets.update(owner, id, ticket.version, { status: 'open' })
    const fresh = await rerun()
    expect(a.runs[0]!.stopped).toBe(true)
    fresh.finish()
    await settlesAs(id, 'done')
    expect(await conflicts()).toEqual([])
  }, 90_000)

  // Several real dispatch, lease and sync rounds against Postgres.
  it('keeps a reopen that reaches the machine just as its run finishes', async () => {
    const id = await runningOnA()
    const ticket = await b.engine.tickets.get(owner, id)
    // The machine stops a run once it sees the reopen: end it on its own right then.
    a.engine.runner.stop = async () => a.runs[0]!.finish()
    await b.engine.tickets.update(owner, id, ticket.version, { status: 'open' })
    await rerun()
    expect(a.runs[0]!.stopped).toBe(false)
    expect((await centralTicket(id))?.status).not.toBe('done')
  }, 90_000)

  // Several real dispatch, lease and sync rounds against Postgres.
  it('keeps a cancel made offline after the other machine finished the ticket', async () => {
    const id = await runningOnA()
    b.link.cut()
    a.runs[0]!.finish()
    await vi.waitFor(async () => expect((await centralTicket(id))?.status).toBe('done'), WAIT)
    await b.engine.recovery.cancel(owner, id)
    b.link.restore()
    await sees(b, id, { status: 'done' })
    expect((await centralTicket(id))?.status).toBe('done')
    expect(await holders(id)).toEqual([])
  }, 90_000)
})
