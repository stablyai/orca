import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CLAIM_HEARTBEAT_MS,
  CLAIM_LEASE_MS,
  TEST_DSN_ENV,
  type Actor,
  type Database,
  type EngineContext,
  type EventStore,
  type Queryable
} from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createWorkflowService } from '../workflows'
import { createClaimService } from '.'

const machine = (id: string): Actor => ({
  kind: 'machine',
  memberId: null,
  machineId: id,
  role: 'member'
})

// Stands in for the ticket store so this suite exercises claims alone.
const events: Pick<EventStore, 'append'> = {
  append: async (tx, event) => {
    const id = randomUUID()
    await tx.query(
      'INSERT INTO events (id, author, type, ticket_id, data) VALUES ($1, $2, $3, $4, $5)',
      [id, event.author, event.type, event.ticketId, event.data]
    )
    return { ...event, id, sequence: 0, createdAt: '' }
  }
}

// The database judges a removal by its own clock, so a live claim has to end after any real date.
const FAR_AHEAD = Date.parse('2099-01-01T00:00:00Z')

const blockedQueries = async (db: Database): Promise<number> => {
  const rows = await db.query(
    `SELECT 1 FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock'`
  )
  return rows.length
}

describe.skipIf(!process.env[TEST_DSN_ENV])('claims', () => {
  let temp: TemporaryDatabase
  let time: number
  const service = (db: Database, store = events) => {
    const partial = { db, events: store, clock: { now: () => new Date(time) } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claims reads only these three
    return createClaimService(partial as unknown as EngineContext)
  }

  beforeEach(async () => {
    time = Date.parse('2026-01-01T00:00:00Z')
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('a', 'owner', 'A', 'computer', true), ('b', 'owner', 'B', 'computer', true)`
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(
      `INSERT INTO tickets (id, project_id, title) VALUES ('t', 'p', 'T'), ('u', 'p', 'U')`
    )
  })

  afterEach(async () => {
    await temp.drop()
  })

  it('gives two concurrent claimers one winner', async () => {
    const first = service(temp.db)
    const second = service(temp.connect())
    const results = await Promise.all([
      first.claim(machine('a'), 't', 'a'),
      second.claim(machine('b'), 't', 'b')
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(results.find(Boolean)?.claimNumber).toBe(1)
  })

  it('releases while another machine is claiming the ticket, without a deadlock', async () => {
    const claimer = service(temp.connect())
    let next: ReturnType<typeof claimer.claim> | undefined
    // Holds the release mid-transaction until the other claim is waiting on its locks.
    const releaser = service(temp.db, {
      append: async (tx, event) => {
        if (event.type === 'claim.released') {
          next = claimer.claim(machine('b'), 't', 'b')
          next.catch(() => {})
          await expect.poll(() => blockedQueries(temp.db)).toBe(1)
        }
        return events.append(tx, event)
      }
    })
    const held = await releaser.claim(machine('a'), 't', 'a')

    await releaser.release(machine('a'), held!)

    expect((await next)?.claimNumber).toBe(2)
  })

  it.each(['a new claim', 'its own lapsed claim'])(
    'never leaves a removed computer with %s, whichever comes first',
    async (kind) => {
      time = FAR_AHEAD
      if (kind === 'its own lapsed claim') {
        await temp.db.query(
          `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
           VALUES ('t', 'a', 'old', 1, '2025-01-01'), ('u', 'b', 'old', 1, '2025-01-01')`
        )
      }
      const remove = (db: Queryable, id: string) =>
        db.query('SELECT quibo_remove_machine($1, now())', [id])
      const other = temp.connect()

      let late: Promise<unknown> | undefined
      await other.transaction(async (tx) => {
        await remove(tx, 'a')
        late = service(temp.db).claim(machine('a'), 't', 'a')
        late.catch(() => {})
        await expect.poll(() => blockedQueries(temp.db)).toBe(1)
      })
      await expect(late).rejects.toMatchObject({ code: 'not-found' })

      let removal: Promise<unknown> | undefined
      const claimed = await service(temp.db, {
        append: async (tx, event) => {
          removal = remove(other, 'b')
          removal.catch(() => {})
          await expect.poll(() => blockedQueries(temp.db)).toBe(1)
          return events.append(tx, event)
        }
      }).claim(machine('b'), 'u', 'b')
      expect(claimed).not.toBeNull()
      await expect(removal).rejects.toThrow('working on a ticket')
    }
  )

  it('never revives the lapsed claim of a removed computer', async () => {
    const claims = service(temp.db)
    const old = (await claims.claim(machine('a'), 't', 'a'))!
    await temp.db.query(`SELECT quibo_remove_machine('a', now())`)

    time = FAR_AHEAD
    await expect(claims.renew(machine('a'), old)).rejects.toMatchObject({ code: 'claim-lost' })
    expect(await claims.claim(machine('b'), 't', 'b')).not.toBeNull()
  })

  it('refuses an expired or superseded claim for writes and pushes', async () => {
    const claims = service(temp.db)
    const old = (await claims.claim(machine('a'), 't', 'a'))!

    time += CLAIM_HEARTBEAT_MS
    await claims.heartbeat(machine('a'), old)
    time += CLAIM_LEASE_MS - 1
    expect(await claims.holds(machine('a'), old)).toBe(true)
    expect(await claims.claim(machine('b'), 't', 'b')).toBeNull()

    time += 1
    expect(await claims.holds(machine('a'), old)).toBe(false)
    await expect(claims.heartbeat(machine('a'), old)).rejects.toMatchObject({ code: 'claim-lost' })
    await expect(claims.release(machine('a'), old)).rejects.toMatchObject({ code: 'claim-lost' })

    const next = (await claims.claim(machine('b'), 't', 'b'))!
    expect(next.claimNumber).toBe(2)
    expect(await claims.holds(machine('a'), old)).toBe(false)
    await expect(claims.heartbeat(machine('a'), old)).rejects.toMatchObject({ code: 'claim-lost' })
    expect(await claims.holds(machine('a'), next)).toBe(false)

    await claims.release(machine('b'), next)
    expect((await claims.claim(machine('a'), 't', 'a'))?.claimNumber).toBe(3)
  })

  it('refuses a disabled workflow, also after a save that omits the flag', async () => {
    const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
    const context = { db: temp.db, events, clock: { now: () => new Date(time) } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: save reads only these three
    const workflows = createWorkflowService(context as unknown as EngineContext)
    const workflow = { name: 'w', steps: [], runner: { kind: 'any' as const }, requiredSecrets: [] }
    await workflows.save(owner, { ...workflow, disabled: true })
    await workflows.save(owner, workflow)
    await temp.db.query(`UPDATE tickets SET workflow_name = 'w' WHERE id = 't'`)
    await expect(service(temp.db).claim(machine('a'), 't', 'a')).rejects.toThrow('disabled')
  })
  it('lets a cloud runner claim only what a rule permits and the budget covers', async () => {
    await temp.db.query(`UPDATE machines SET kind = 'cloud' WHERE id = 'b'`)
    const claims = service(temp.db)
    await expect(claims.claim(machine('b'), 't', 'b')).rejects.toThrow(
      "Runs only on people's computers"
    )

    await temp.db.query(
      `INSERT INTO ticket_overrides (ticket_id, runner) VALUES ('t', '{"kind":"cloud-only"}')`
    )
    await temp.db.query(
      `INSERT INTO budgets (scope_kind, scope_id, limit_amount) VALUES ('global', NULL, 1)`
    )
    await temp.db.query(`INSERT INTO spend (ticket_id, machine_id, amount) VALUES ('t', 'b', 1)`)
    await expect(claims.claim(machine('b'), 't', 'b')).rejects.toThrow(
      'The overall budget is used up: 1 spent of 1'
    )

    await temp.db.query('UPDATE budgets SET limit_amount = 2')
    const held = (await claims.claim(machine('b'), 't', 'b'))!
    await claims.release(machine('b'), held)

    // The budget is a stop for cloud runners only.
    await temp.db.query(`DELETE FROM ticket_overrides`)
    await temp.db.query('UPDATE budgets SET limit_amount = 1')
    await expect(claims.claim(machine('a'), 't', 'a')).resolves.toMatchObject({ machineId: 'a' })
  })
})
