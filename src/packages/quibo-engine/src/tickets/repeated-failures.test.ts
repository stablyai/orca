import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'

const boot: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
const LONG_AGO = { from: '2020-01-01T00:00:00.000Z' }
const FAR_AHEAD = { from: '2999-01-01T00:00:00.000Z' }

describe.skipIf(!process.env[TEST_DSN_ENV])('repeated failures', () => {
  let temp: TemporaryDatabase
  let engine: Engine
  let owner: Actor
  let projectId: string

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    engine = createEngine({
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {
        dispatcher: { intervalMs: 20, minFreeDiskBytes: 0, minFreeMemoryBytes: 0 },
        triage: { enabled: false },
        fakeRunner: {
          tickets: {
            1: { outcome: 'crash', message: 'push failed, API_TOKEN=hunter2hunter2' },
            2: { outcome: 'blocked', message: 'Which colour?' },
            3: { outcome: 'crash' }
          }
        }
      }
    })
    await engine.db.migrate()
    await startNewTickets(engine.db)
    const member = await engine.members.add(boot, 'Owner', 'owner')
    owner = { kind: 'person', memberId: member.id, machineId: null, role: 'owner' }
    const machine = await engine.machines.register(owner, { name: 'box', kind: 'computer' })
    await engine.machines.setRunAgents(owner, machine.id, true)
    Object.assign(engine.config.options.dispatcher ?? {}, { machineId: machine.id })
    projectId = (await engine.members.addProject(owner, { name: 'P', repo: null, folder: null })).id
    await engine.start()
  })

  afterEach(async () => {
    await engine.stop()
    await temp.drop()
  })

  const stopped = (id: string) =>
    expect
      .poll(async () => {
        const claim = await engine.claims.get(owner, id)
        return claim ? 'claimed' : (await engine.tickets.get(owner, id)).status
      })
      .toBe('needs-owner')

  it('counts failed runs only, and hides secrets in the error', async () => {
    const ids: string[] = []
    for (const title of ['fails', 'asks', 'fails once']) {
      ids.push((await engine.tickets.create(owner, { projectId, title })).id)
    }
    await Promise.all(ids.map(stopped))
    for (const id of ids.slice(0, 2)) {
      const { version } = await engine.tickets.get(owner, id)
      await engine.tickets.update(owner, id, version, { status: 'open' })
      await stopped(id)
    }

    expect(await engine.tickets.repeatedFailures(owner, LONG_AGO)).toEqual([
      {
        ticketId: ids[0],
        failures: 2,
        lastFailedAt: expect.any(String),
        lastStep: null,
        lastError: 'push failed, API_TOKEN=[redacted]'
      }
    ])
    expect(await engine.tickets.repeatedFailures(owner, FAR_AHEAD)).toEqual([])
  })
})
