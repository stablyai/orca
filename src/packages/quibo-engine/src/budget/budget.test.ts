import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore } from '../tickets'
import { createBudgetService } from '.'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const runner: Actor = { kind: 'machine', memberId: 'owner', machineId: 'm1', role: 'owner' }
const agent: Actor = { ...runner, kind: 'agent' }

describe.skipIf(!process.env[TEST_DSN_ENV])('budget', () => {
  let temp: TemporaryDatabase
  const service = () => {
    const partial = { db: temp.db, clock: { now: () => new Date('2026-01-01T00:00:00Z') } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: budget reads only these and events
    const context = partial as unknown as EngineContext
    context.events = createEventStore(context)
    return createBudgetService(context)
  }

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind) VALUES
       ('m1', 'owner', 'One', 'computer'), ('m2', 'owner', 'Two', 'cloud')`
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(
      `INSERT INTO tickets (id, project_id, title) VALUES ('t', 'p', 'T'), ('u', 'p', 'U')`
    )
  })

  afterEach(() => temp.drop())

  it('refuses only a cloud runner once spend reaches the limit, and says why', async () => {
    const budget = service()
    await budget.set(owner, { scope: { kind: 'project', id: 'p' }, tiers: [0.1], limit: 0.3 })
    await budget.record(runner, { ticketId: 't', machineId: 'm1', amount: 0.1 })
    await expect(budget.mayClaim(owner, 'u', 'm2')).resolves.toEqual({ allowed: true })
    // 0.1 + 0.2 must land exactly on 0.3, across another ticket and machine of the project.
    await budget.record(owner, { ticketId: 'u', machineId: 'm2', amount: 0.2 })
    await expect(budget.mayClaim(runner, 't', 'm1')).resolves.toEqual({ allowed: true })
    await expect(budget.mayClaim(owner, 't', 'm2')).resolves.toEqual({
      allowed: false,
      reason: 'The project budget is used up: 0.3 spent of 0.3'
    })
    await expect(budget.list(owner)).resolves.toMatchObject([{ spent: 0.3, limit: 0.3 }])
  })

  it('counts a run cost once when the write is retried after a lost reply', async () => {
    const budget = service()
    const spend = { ticketId: 't', machineId: 'm2', amount: 2, uid: randomUUID() }
    await budget.record(owner, spend)
    await budget.record(owner, spend)

    await expect(temp.db.query(`SELECT sum(amount)::float AS total FROM spend`)).resolves.toEqual([
      { total: 2 }
    ])
  })

  it('refuses a claim on a machine that reported a subscription limit', async () => {
    await temp.db.query(`UPDATE machines SET blocked_reason = '5-hour limit' WHERE id = 'm1'`)
    await expect(service().mayClaim(runner, 't', 'm1')).resolves.toEqual({
      allowed: false,
      reason: 'This machine stopped claiming: 5-hour limit'
    })
  })

  it('keeps runner and agent tokens from raising limits or forging spend', async () => {
    const budget = service()
    const global = { scope: { kind: 'global', id: null }, tiers: [], limit: 100 } as const
    for (const actor of [runner, agent]) {
      await expect(budget.set(actor, { ...global, tiers: [] })).rejects.toMatchObject({
        code: 'forbidden'
      })
    }
    for (const [actor, machineId] of [
      [runner, 'm2'],
      [agent, 'm1']
    ] as const) {
      await expect(
        budget.record(actor, { ticketId: 't', machineId, amount: 1 })
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
    await expect(
      budget.record(runner, { ticketId: 't', machineId: 'm1', amount: -1 })
    ).rejects.toMatchObject({ code: 'invalid' })
  })
})
