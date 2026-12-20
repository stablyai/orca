// POST /__admin/inspect: the director's census read of one host object. Must answer the row's
// epoch and whether it matches, and change nothing (an object nobody pushed gets no storage).
import { DatabaseSync } from 'node:sqlite'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { InspectBodySchema, type InspectBody } from '../src/admin'
import { inspectHost } from '../src/inspect'
import { ObjectStore } from '../src/object-store'
import { baseEnv, hostNamespace, stubObjectGlobals } from './director-fixture'
import { nodeObjectSql } from './object-sqlite-fake'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { HostRelay } = await import('../src/host-relay')

const CELL = 'edge'
const HOST = 'edgecohorthost01'
const USER = 'user-1'
const body = (over: Partial<InspectBody> = {}): InspectBody => ({ relayHostId: HOST, userId: USER, ...over })

function objectStore(): { store: ObjectStore; db: DatabaseSync } {
  const db = new DatabaseSync(':memory:')
  let open = false
  const store = new ObjectStore(
    nodeObjectSql(db),
    async (operation) => {
      if (open) { throw new Error('nested storage transaction') }
      open = true
      db.exec('BEGIN')
      try {
        const result = await operation()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      } finally {
        open = false
      }
    },
    CELL
  )
  return { store, db }
}

function snapshot(db: DatabaseSync): string {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[]
  return JSON.stringify(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]))
}

describe('edge inspect (director census read)', () => {
  it('answers none for an object without the host row', async () => {
    const { store } = objectStore()
    expect(inspectHost(store, CELL, body())).toEqual({ outcome: 'none' })
    await store.applyAssignment({ userId: USER, relayHostId: HOST, cellId: CELL, assignmentEpoch: 1, devices: [] })
    expect(inspectHost(store, CELL, body({ relayHostId: 'otherhost0000001' }))).toEqual({ outcome: 'none' })
  })

  it('answers the epoch and whether the row names the expected user and this cell', async () => {
    const { store } = objectStore()
    await store.applyAssignment({ userId: USER, relayHostId: HOST, cellId: CELL, assignmentEpoch: 7, devices: [] })
    expect(inspectHost(store, CELL, body())).toEqual({ outcome: 'assigned', sameUser: true, onThisCell: true, frozen: false, assignmentEpoch: 7 })
    expect(inspectHost(store, CELL, body({ userId: 'user-2' }))).toMatchObject({ sameUser: false, assignmentEpoch: 7 })
    store.freezeForExport()
    expect(inspectHost(store, CELL, body())).toMatchObject({ frozen: true })
    await store.applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 8 })
    expect(inspectHost(store, CELL, body())).toMatchObject({ onThisCell: false, assignmentEpoch: 8 })
  })

  it('changes nothing in the object, whatever the answer', async () => {
    const { store, db } = objectStore()
    await store.applyAssignment({ userId: USER, relayHostId: HOST, cellId: CELL, assignmentEpoch: 1, devices: [] })
    const before = snapshot(db)
    inspectHost(store, CELL, body())
    inspectHost(store, CELL, body({ userId: 'user-2' }))
    inspectHost(store, CELL, body({ relayHostId: 'otherhost0000001' }))
    expect(snapshot(db)).toBe(before)
  })

  it('names no user in its answer, and takes a strict body', () => {
    expect(InspectBodySchema.safeParse(body()).success).toBe(true)
    expect(InspectBodySchema.safeParse({ ...body(), extra: 1 }).success).toBe(false)
    expect(InspectBodySchema.safeParse(body({ relayHostId: 'short' })).success).toBe(false)
  })
})

describe('HostRelay.adminInspect', () => {
  beforeAll(stubObjectGlobals)
  const setup = () => {
    const env: Record<string, unknown> = { ...baseEnv('{"keys":[]}'), EDGE_BACKEND: 'object', SPIKE_DEBUG: '1' }
    const hosts = hostNamespace((ctx) => new HostRelay(ctx, env))
    env.HOST_RELAY = hosts.namespace
    const relay = hosts.namespace.get(HOST)
    return { relay, state: hosts.objects.get(HOST)!.state }
  }
  const guard = (jti: string) => ({ jti, expiresAt: Date.now() + 60_000 })

  it('an object nobody pushed answers none and gets no storage, not even the jti', async () => {
    const { relay, state } = setup()
    expect(await relay.adminInspect(body(), guard('jti-inspect-00000001'))).toEqual({ outcome: 'none' })
    expect(state.tables()).toBe(0)
    expect(state.kv.size).toBe(0)
  })

  it('answers a pushed row, records only the jti, and refuses a replay', async () => {
    const { relay, state } = setup()
    await relay.adminAssign({ userId: USER, relayHostId: HOST, cellId: CELL, assignmentEpoch: 3, devices: [] })
    const rows = state.db.prepare('SELECT * FROM edge_assignment').all()
    expect(await relay.adminInspect(body(), guard('jti-inspect-00000002'))).toEqual({
      outcome: 'assigned',
      sameUser: true,
      onThisCell: true,
      frozen: false,
      assignmentEpoch: 3
    })
    expect(await relay.adminInspect(body(), guard('jti-inspect-00000002'))).toEqual({ outcome: 'replay' })
    expect(state.db.prepare('SELECT * FROM edge_assignment').all()).toEqual(rows)
  })
})
