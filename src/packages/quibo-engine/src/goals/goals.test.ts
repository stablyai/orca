import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createGoalService } from '.'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const agent: Actor = { ...owner, kind: 'agent' }

describe.skipIf(!process.env[TEST_DSN_ENV])('goals', () => {
  let temp: TemporaryDatabase
  let now = new Date('2026-01-01T00:00:00Z')
  const service = () => {
    const partial = { db: temp.db, clock: { now: () => now } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: goals reads only these
    return createGoalService(partial as unknown as EngineContext)
  }
  const plan = {
    title: 'G',
    metric: 'users',
    target: 100,
    budget: 10,
    deadline: '2026-01-11T00:00:00Z'
  }

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind) VALUES ('m', 'owner', 'M', 'computer')`
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(
      `INSERT INTO tickets (id, project_id, title, status) VALUES
       ('a', 'p', 'A', 'done'), ('b', 'p', 'B', 'open'), ('c', 'p', 'C', 'cancelled')`
    )
    await temp.db.query(
      `INSERT INTO spend (ticket_id, machine_id, amount) VALUES ('a', 'm', 2), ('c', 'm', 1)`
    )
  })

  afterEach(() => temp.drop())

  it('counts a relinked ticket once, and flags money or metric running ahead of time', async () => {
    const goals = service()
    const goal = await goals.create(owner, plan)
    const first = await goals.addMilestone(owner, { goalId: goal.id, title: 'One' })
    const second = await goals.addMilestone(owner, { goalId: goal.id, title: 'Two' })
    for (const ticketId of ['a', 'b', 'c']) {
      await goals.link(owner, first.id, ticketId)
    }
    await goals.link(owner, second.id, 'a')
    await goals.measure(owner, goal.id, 50)
    now = new Date('2026-01-05T00:00:00Z')

    await expect(goals.list(owner)).resolves.toMatchObject([
      {
        spent: 3,
        progress: { done: 1, total: 2 },
        offTrack: false,
        milestones: [{ ticketIds: ['b', 'c'] }, { ticketIds: ['a'] }]
      }
    ])
    now = new Date('2026-01-07T00:00:00Z')
    await expect(goals.list(owner)).resolves.toMatchObject([{ offTrack: true }])
    await goals.setClosed(owner, goal.id, true)
    await expect(goals.list(owner)).resolves.toMatchObject([{ offTrack: false }])
    await goals.setClosed(owner, goal.id, false)
    await expect(goals.list(owner)).resolves.toMatchObject([{ closedAt: null, offTrack: true }])
  })

  it('refuses control characters in goal and milestone names', async () => {
    const invalid = { code: 'invalid' }
    const goals = service()
    await expect(goals.create(owner, { ...plan, title: 'a\0b' })).rejects.toMatchObject(invalid)
    await expect(goals.create(owner, { ...plan, metric: 'a\nb' })).rejects.toMatchObject(invalid)
    const goal = await goals.create(owner, plan)
    await expect(
      goals.addMilestone(owner, { goalId: goal.id, title: 'a\tb' })
    ).rejects.toMatchObject(invalid)
  })

  it('keeps an agent from setting a budget or moving cost between goals', async () => {
    const goals = service()
    await expect(goals.create(agent, plan)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(goals.link(agent, 'x', 'a')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(goals.measure(agent, 'x', 1)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(goals.setClosed(agent, 'x', true)).rejects.toMatchObject({ code: 'forbidden' })
  })
})
