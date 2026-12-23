import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAuthenticator, createMachineService } from '.'
import { TEST_DSN_ENV, type Actor, type EngineContext, type Role } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'

const person = (memberId: string, role: Role): Actor => ({
  kind: 'person',
  memberId,
  machineId: null,
  role
})
const omar = person('omar', 'owner')

describe.skipIf(!process.env[TEST_DSN_ENV])('machine tokens', () => {
  let temp: TemporaryDatabase
  let context: EngineContext

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(
      `INSERT INTO members (id, name, role)
       VALUES ('omar', 'Omar', 'owner'), ('ada', 'Ada', 'admin')`
    )
    const events: Pick<EngineContext['events'], 'append'> = {
      append: async (tx, event) => {
        await tx.query('INSERT INTO events (id, author, type, data) VALUES ($1, $2, $3, $4)', [
          randomUUID(),
          event.author,
          event.type,
          event.data
        ])
        return { ...event, id: '', sequence: 0, createdAt: '' }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: machines reads only these members
    context = {
      db: temp.db,
      events,
      clock: { now: () => new Date('2026-01-01T00:00:00Z') }
    } as EngineContext
  })
  afterEach(async () => {
    await temp.drop()
  })

  it('stores only a hash and rejects replaced or revoked tokens', async () => {
    const machines = createMachineService(context)
    const { authenticate } = createAuthenticator(context)
    const mini = await machines.register(omar, { name: 'mini', kind: 'computer' })
    expect(mini.runAgents).toBe(false)

    const first = (await machines.issueToken(omar, mini.id)).token
    const second = (await machines.issueToken(omar, mini.id)).token
    expect(await authenticate(first)).toBeNull()
    expect(await authenticate(second)).toMatchObject({ kind: 'person', machineId: mini.id })
    const [stored] = await temp.db.query<{ dump: string }>(
      `SELECT concat((SELECT json_agg(t) FROM machine_tokens t),
         (SELECT json_agg(e) FROM events e), (SELECT json_agg(m) FROM machines m)) AS dump`
    )
    expect(stored?.dump).toContain('machine.token-issued')
    expect(stored?.dump).not.toContain(second.slice(4))

    await machines.revokeToken(omar, mini.id)
    expect(await authenticate(second)).toBeNull()
  })

  it('never lets a runner token or an admin gain an owner’s rights', async () => {
    const machines = createMachineService(context)
    const mini = await machines.register(omar, { name: 'mini', kind: 'computer' })
    const { token } = await machines.issueToken(omar, mini.id)
    await machines.setRunAgents(omar, mini.id, true)
    const runner = await createAuthenticator(context).authenticate(token)
    expect(runner?.kind).toBe('machine')
    expect((await machines.setRunAgents(runner!, mini.id, true)).runAgents).toBe(true)

    for (const actor of [runner!, person('ada', 'admin')]) {
      await expect(machines.issueToken(actor, mini.id)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(machines.setRunAgents(actor, mini.id, false)).rejects.toMatchObject({
        code: 'forbidden'
      })
    }
  })

  it('never turns a token agents could read into a person', async () => {
    const machines = createMachineService(context)
    const mini = await machines.register(omar, { name: 'mini', kind: 'computer' })
    await machines.setRunAgents(omar, mini.id, true)
    const { token } = await machines.issueToken(omar, mini.id)

    await machines.setRunAgents(omar, mini.id, false)
    expect(await createAuthenticator(context).authenticate(token)).toBeNull()
  })

  it('removes a computer for good and keeps its history', async () => {
    const machines = createMachineService(context)
    const { authenticate } = createAuthenticator(context)
    const mini = await machines.register(omar, { name: 'mini', kind: 'computer' })
    const old = await machines.register(omar, { name: 'old', kind: 'computer' })
    const { token } = await machines.issueToken(omar, old.id)
    const { token: runnerToken } = await machines.issueToken(omar, mini.id)
    await machines.setRunAgents(omar, mini.id, true)

    const itself = await authenticate(token)
    await expect(machines.remove(itself!, old.id)).rejects.toMatchObject({ code: 'invalid' })
    const runner = await authenticate(runnerToken)
    for (const actor of [runner!, person('ada', 'admin')]) {
      await expect(machines.remove(actor, old.id)).rejects.toMatchObject({ code: 'forbidden' })
    }

    await temp.db.query(`INSERT INTO workflows (name, steps, runner)
      VALUES ('deploy', '[]', '${JSON.stringify({ kind: 'machine', machineId: old.id })}')`)
    await expect(machines.remove(omar, old.id)).rejects.toThrow('workflow deploy')
    await temp.db.query('DELETE FROM workflows')

    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(`INSERT INTO tickets (id, project_id, title) VALUES ('t', 'p', 'T')`)
    await temp.db.query(
      `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
       VALUES ('t', $1, 'l', 1, now() + interval '1 hour')`,
      [old.id]
    )
    await expect(machines.remove(omar, old.id)).rejects.toThrow('working on a ticket')
    await temp.db.query(`UPDATE claims SET expires_at = '2025-01-01'`)

    await machines.remove(omar, old.id)
    expect((await machines.list(omar)).map(({ name }) => name)).toEqual(['mini'])
    expect(await authenticate(token)).toBeNull()
    for (const revive of [
      () => machines.issueToken(omar, old.id),
      () => machines.setRunAgents(omar, old.id, true),
      () => machines.seen({ ...omar, kind: 'engine' }, old.id, {})
    ]) {
      await expect(revive()).rejects.toMatchObject({ code: 'not-found' })
    }
    expect(await temp.db.query('SELECT machine_id FROM claims')).toEqual([{ machine_id: old.id }])
  })
})
