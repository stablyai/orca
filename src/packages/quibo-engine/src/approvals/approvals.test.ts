import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClaimService } from '../claims'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEventStore } from '../tickets'
import { createApprovalService, useMachineAllowance } from '.'

const person: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const machine: Actor = { kind: 'machine', memberId: null, machineId: 'a', role: 'member' }
const agent: Actor = { kind: 'agent', memberId: 'owner', machineId: 'a', role: 'owner' }
const engine: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('approvals', () => {
  let temp: TemporaryDatabase
  let context: EngineContext

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    const partial = { db: temp.db, clock: { now: () => new Date('2026-01-01T00:00:00Z') } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is assigned below
    context = partial as unknown as EngineContext
    context.events = createEventStore(context)
    context.claims = createClaimService(context)
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('a', 'owner', 'A', 'computer', true), ('b', 'owner', 'B', 'computer', true)`
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(`INSERT INTO tickets (id, project_id, title) VALUES ('t', 'p', 'T')`)
  })

  afterEach(async () => {
    await temp.drop()
  })

  it('lets only a person decide, once, while the waiting ticket keeps its claim', async () => {
    const approvals = createApprovalService(context)
    const claim = (await context.claims.claim(machine, 't', 'a'))!
    const pending = await approvals.request(agent, 't', 'deploy')

    for (const actor of [agent, machine, engine]) {
      await expect(approvals.decide(actor, pending.id, 'approved')).rejects.toMatchObject({
        code: 'forbidden'
      })
    }
    expect(await context.claims.holds(machine, claim)).toBe(true)
    expect(await temp.db.query('SELECT status FROM tickets')).toEqual([
      { status: 'needs-approval' }
    ])

    const results = await Promise.allSettled([
      approvals.decide(person, pending.id, 'approved'),
      approvals.decide(person, pending.id, 'rejected')
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(await context.claims.holds(machine, claim)).toBe(true)
  })

  it('lets only the owner role decide what was asked of the owner', async () => {
    const approvals = createApprovalService(context)
    await context.claims.claim(machine, 't', 'a')
    const members = (['admin', 'member'] as const).map((role): Actor => ({ ...person, role }))
    const open = await approvals.request(engine, 't', 'review')
    await expect(approvals.decide(members[1], open.id, 'approved')).resolves.toMatchObject({
      decision: 'approved'
    })

    const { id } = await approvals.request(engine, 't', 'merge', 'owner')
    for (const actor of members) {
      for (const decision of ['approved', 'rejected'] as const) {
        await expect(approvals.decide(actor, id, decision)).rejects.toMatchObject({
          code: 'forbidden',
          message: 'Only the owner can approve or reject merge'
        })
      }
    }
    for (const actor of [agent, machine, engine]) {
      await expect(approvals.decide(actor, id, 'approved')).rejects.toMatchObject({
        code: 'forbidden'
      })
    }
    await expect(approvals.decide(person, id, 'approved')).resolves.toMatchObject({
      decision: 'approved'
    })
  })

  it('never leaves a person step with a request someone else made', async () => {
    const approvals = createApprovalService(context)
    await context.claims.claim(machine, 't', 'a')
    const early = await approvals.request(agent, 't', 'merge')
    expect(await approvals.request(engine, 't', 'merge', 'owner')).toMatchObject({
      id: early.id,
      approver: 'owner'
    })

    await temp.db.query(
      `INSERT INTO workflows (name, steps)
       VALUES ('flow', '[{"name":"deploy","needsApproval":true,"kind":"person"}]')`
    )
    await temp.db.query(`UPDATE tickets SET workflow_name = 'flow'`)
    await expect(approvals.request(agent, 't', 'deploy')).rejects.toMatchObject({
      code: 'forbidden'
    })
  })

  it('spends a one-time machine allowance once', async () => {
    const approvals = createApprovalService(context)
    await expect(approvals.allowMachineOnce(agent, 't', 'b')).rejects.toMatchObject({
      code: 'forbidden'
    })
    await approvals.allowMachineOnce(person, 't', 'b')

    expect(await useMachineAllowance(context, engine, 't', 'a')).toBe(false)
    const uses = await Promise.all([
      useMachineAllowance(context, engine, 't', 'b'),
      useMachineAllowance(context, engine, 't', 'b')
    ])
    expect(uses.sort()).toEqual([false, true])
  })
})
