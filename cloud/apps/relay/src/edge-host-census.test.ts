// The edge host census and index backfill (edge-host-census.ts, POST /v1/admin/edge-host-census
// and /v1/admin/edge-host-index-backfill): counts only, a sealed cursor, paced edge calls, and the
// census never calls a mutating edge op.
import { afterEach, describe, expect, it, vi } from 'vitest'
// The real route rule (relayAdminIdentityMayAccess) over test tokens named for their identity.
vi.mock('./admin-token-verifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./admin-token-verifier.js')>()
  const identities: Record<string, Parameters<typeof actual.relayAdminIdentityMayAccess>[0]> = {
    'deploy-token': 'deploy',
    'monitor-token': 'monitor',
    'capacity-token': 'capacity',
    'fence-token': 'fence'
  }
  return {
    ...actual,
    createAdminTokenVerifier: () => async (token: string, route?: string) => {
      const identity = identities[token]
      return identity !== undefined && (!route || actual.relayAdminIdentityMayAccess(identity, route))
    },
    createReadOnlyAdminTokenVerifier: () => async () => false,
    createRegionalRehomeControlApplyTokenVerifier: () => async () => false,
    createRegionalRehomeRuntimeTokenVerifier: () => async () => false,
    createRegionalRehomeTokenVerifier: () => async () => false,
    createRuntimeTokenVerifier: () => async () => false
  }
})

import { createRelayApp } from './app.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import { RelayAssignmentStore } from './assignment/assignment-store.js'
import { jwtVerify } from 'jose'
import { EDGE_ADMIN_AUDIENCE, EdgeAdminUnavailableError, createEdgeAdmin, type EdgeInspectResult } from './edge-admin-client.js'
import { EDGE_CELL_ID } from './edge-relay.js'
import {
  EdgeHostCensus,
  classifyInspect,
  openCensusCursor,
  sealCensusCursor,
  type EdgeHostCensusDependencies
} from './edge-host-census.js'
import { config, OTHER, RETIRING, T0 } from './test-fixtures/edge-dormant-move-fixtures.js'

const KEY = new TextEncoder().encode('edge-admin-key-with-at-least-32-bytes!!')
const OTHER_KEY = new TextEncoder().encode('another-edge-admin-key-at-least-32-bytes')
const host = (n: number) => `censushost${String(n).padStart(6, '0')}`

const databases: RelayDatabase[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const database of databases.splice(0)) await database.close()
})

type Calls = { op: string; at: number }[]

function fakeAdmin(options: {
  objects?: Map<string, EdgeInspectResult>
  index?: Map<string, string[]> | null
  inspectStatus?: number
  clock?: { now: number }
  calls?: Calls
} = {}) {
  const calls = options.calls ?? []
  const record = (op: string) => calls.push({ op, at: options.clock?.now ?? 0 })
  const index = options.index === undefined ? new Map<string, string[]>() : options.index
  return {
    calls,
    admin: {
      inspect: vi.fn(async ({ relayHostId }: { relayHostId: string; userId: string }) => {
        record('inspect')
        if (options.inspectStatus) throw new EdgeAdminUnavailableError(`status_${options.inspectStatus}`)
        return options.objects?.get(relayHostId) ?? { outcome: 'none' as const }
      }),
      verify: vi.fn(async ({ relayHostId }: { relayHostId: string }) => {
        record('verify')
        return options.objects?.get(relayHostId)?.outcome === 'assigned' ? { outcome: 'none' as const } : { outcome: 'not_here' as const }
      }),
      listHosts: vi.fn(async (userId: string) => {
        record('list-hosts')
        return index === null ? null : [...(index.get(userId) ?? [])]
      }),
      indexHost: vi.fn(async (userId: string, relayHostId: string) => {
        record('index-host')
        if (index === null) return null
        index.set(userId, [...(index.get(userId) ?? []), relayHostId])
        return 'indexed' as const
      })
    }
  }
}

const assigned = (epoch: number, over: Partial<Extract<EdgeInspectResult, { outcome: 'assigned' }>> = {}): EdgeInspectResult => ({
  outcome: 'assigned',
  sameUser: true,
  onThisCell: true,
  frozen: false,
  assignmentEpoch: epoch,
  ...over
})

async function edgeStore(rows: { userId: string; relayHostId: string; cellId?: string; epoch?: number }[]) {
  const database = await openInMemoryRelayDatabase()
  databases.push(database)
  const store = new RelayAssignmentStore(database, () => T0)
  await store.reconcileCells([RETIRING, OTHER], true)
  for (const row of rows) {
    await database.query(
      `INSERT INTO relay_assignments
       (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
        reserved_controls, reserved_splices, reserved_invites, pending_installs,
        pending_confirmations, migration_leases)
       VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0)`,
      [row.userId, row.relayHostId, row.cellId ?? EDGE_CELL_ID, row.epoch ?? 4]
    )
  }
  return { database, store }
}

function census(deps: Partial<EdgeHostCensusDependencies> & Pick<EdgeHostCensusDependencies, 'admin' | 'rows'>) {
  return new EdgeHostCensus({ adminSigningKey: KEY, sleep: async () => {}, ...deps })
}

describe('census cursor', () => {
  it('round-trips under the same key only, and names no identity in its text', () => {
    const sealed = sealCensusCursor(KEY, { userId: 'user-visible', relayHostId: host(1) })
    expect(sealed).not.toContain('user-visible')
    expect(Buffer.from(sealed, 'base64url').toString('latin1')).not.toContain('user-visible')
    expect(openCensusCursor(KEY, sealed)).toEqual({ userId: 'user-visible', relayHostId: host(1) })
    expect(openCensusCursor(OTHER_KEY, sealed)).toBeNull()
    expect(openCensusCursor(KEY, 'not-a-cursor')).toBeNull()
  })
})

describe('classifyInspect', () => {
  const row = { userId: 'u', relayHostId: host(1), assignmentEpoch: 4 }
  it('ranks missing, other cell, other user, frozen, then the epoch', () => {
    expect(classifyInspect(row, { outcome: 'none' })).toBe('missing')
    expect(classifyInspect(row, assigned(4, { onThisCell: false, sameUser: false }))).toBe('other_cell')
    expect(classifyInspect(row, assigned(4, { sameUser: false, frozen: true }))).toBe('other_user')
    expect(classifyInspect(row, assigned(4, { frozen: true }))).toBe('frozen')
    expect(classifyInspect(row, assigned(3))).toBe('epoch_behind')
    expect(classifyInspect(row, assigned(5))).toBe('epoch_ahead')
    expect(classifyInspect(row, assigned(4))).toBe('match')
  })
})

describe('EdgeHostCensus.page', () => {
  it('counts object rows and index membership, one list per user, and never mutates', async () => {
    const { store } = await edgeStore([
      { userId: 'user-a', relayHostId: host(1) },
      { userId: 'user-a', relayHostId: host(2), epoch: 6 },
      { userId: 'user-b', relayHostId: host(3) },
      { userId: 'user-c', relayHostId: host(4), cellId: RETIRING.id }
    ])
    const fake = fakeAdmin({
      objects: new Map([[host(1), assigned(4)], [host(2), assigned(5)]]),
      index: new Map([['user-a', [host(1)]]])
    })
    const page = await census({ admin: fake.admin, rows: (after, limit) => store.edgeAssignmentCensusPage(after, limit) }).page({
      mode: 'census',
      objectCheck: 'inspect',
      limit: 50,
      ratePerSecond: 20
    })
    expect(page).toMatchObject({
      rows: 3,
      objectRow: { match: 1, epoch_behind: 1, missing: 1 },
      index: { indexed: 1, not_indexed: 2 },
      edgeCalls: 5,
      cursor: null
    })
    expect(fake.admin.indexHost).not.toHaveBeenCalled()
    expect(JSON.stringify(page)).not.toMatch(/user-|censushost/)
  })

  it('paces edge calls at the rate and stops a page at its budget with a resumable cursor', async () => {
    const clock = { now: 0 }
    const rows = Array.from({ length: 6 }, (_, n) => ({ userId: `user-${n}`, relayHostId: host(n) }))
    const { store } = await edgeStore(rows)
    const fake = fakeAdmin({ clock })
    const run = census({
      admin: fake.admin,
      rows: (after, limit) => store.edgeAssignmentCensusPage(after, limit),
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms
      }
    })
    const first = await run.page({ mode: 'census', objectCheck: 'inspect', limit: 50, ratePerSecond: 10, budgetMs: 350 })
    // 100 ms apart, two calls a row: rows start at 0, 200 and 400 ms; the fourth would start past 350.
    const gaps = fake.calls.slice(1).map((call, i) => call.at - fake.calls[i]!.at)
    expect(gaps.every((gap) => gap >= 100)).toBe(true)
    expect(first.rows).toBe(3)
    expect(first.cursor).toEqual(expect.any(String))
    const second = await run.page({ mode: 'census', objectCheck: 'inspect', limit: 50, ratePerSecond: 20, cursor: first.cursor! })
    expect(second.rows).toBe(3)
    expect(second.cursor).toBeNull()
  })

  it('caps the rate at 20 per second whatever is asked', async () => {
    const clock = { now: 0 }
    const { store } = await edgeStore([{ userId: 'u', relayHostId: host(1) }])
    const fake = fakeAdmin({ clock })
    await census({
      admin: fake.admin,
      rows: (after, limit) => store.edgeAssignmentCensusPage(after, limit),
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms
      }
    }).page({ mode: 'census', objectCheck: 'inspect', limit: 50, ratePerSecond: 1_000 })
    expect(fake.calls[1]!.at - fake.calls[0]!.at).toBeGreaterThanOrEqual(50)
  })

  it('verify mode answers presence only; an edge without inspect stops the census', async () => {
    const { store } = await edgeStore([{ userId: 'u', relayHostId: host(1) }, { userId: 'u', relayHostId: host(2) }])
    const rows = (after: Parameters<typeof store.edgeAssignmentCensusPage>[0], limit: number) => store.edgeAssignmentCensusPage(after, limit)
    const fake = fakeAdmin({ objects: new Map([[host(1), assigned(4)]]) })
    const page = await census({ admin: fake.admin, rows }).page({ mode: 'census', objectCheck: 'verify', limit: 50, ratePerSecond: 20 })
    expect(page.objectRow).toEqual({ present: 1, not_here: 1 })
    expect(fake.admin.inspect).not.toHaveBeenCalled()
    await expect(
      census({ admin: fakeAdmin({ inspectStatus: 404 }).admin, rows }).page({ mode: 'census', objectCheck: 'inspect', limit: 50, ratePerSecond: 20 })
    ).rejects.toThrow('edge_inspect_unavailable')
    const failing = await census({ admin: fakeAdmin({ inspectStatus: 503 }).admin, rows }).page({
      mode: 'census',
      objectCheck: 'inspect',
      limit: 50,
      ratePerSecond: 20
    })
    expect(failing.objectRow).toEqual({ error: 2 })
    expect(failing.errorReasons).toEqual({ inspect_status_503: 2 })
  })

  it('counts an edge without the index as no_index', async () => {
    const { store } = await edgeStore([{ userId: 'u', relayHostId: host(1) }])
    const page = await census({ admin: fakeAdmin({ index: null }).admin, rows: (a, l) => store.edgeAssignmentCensusPage(a, l) }).page({
      mode: 'census',
      objectCheck: 'inspect',
      limit: 50,
      ratePerSecond: 20
    })
    expect(page.index).toEqual({ no_index: 1 })
  })

  it('backfill indexes only unlisted hosts, never inspects, and is idempotent', async () => {
    const { store } = await edgeStore([
      { userId: 'user-a', relayHostId: host(1) },
      { userId: 'user-a', relayHostId: host(2) }
    ])
    const index = new Map([['user-a', [host(1)]]])
    const fake = fakeAdmin({ index })
    const run = census({ admin: fake.admin, rows: (a, l) => store.edgeAssignmentCensusPage(a, l) })
    const first = await run.page({ mode: 'backfill-index', objectCheck: 'inspect', limit: 50, ratePerSecond: 20 })
    expect(first.index).toEqual({ indexed: 1, indexed_now: 1 })
    expect(fake.admin.inspect).not.toHaveBeenCalled()
    expect(index.get('user-a')).toEqual([host(1), host(2)])
    const again = await run.page({ mode: 'backfill-index', objectCheck: 'inspect', limit: 50, ratePerSecond: 20 })
    expect(again.index).toEqual({ indexed: 2 })
  })
})

describe('POST /v1/admin/edge-host-census and edge-host-index-backfill', () => {
  async function app(rows: { userId: string; relayHostId: string }[], fake = fakeAdmin()) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { store } = await edgeStore(rows)
    const edgeHostCensus = census({ admin: fake.admin, rows: (a, l) => store.edgeAssignmentCensusPage(a, l) })
    const relay = createRelayApp(config(), {
      store: {} as never,
      assignments: store,
      edgeHostCensus,
      drain: vi.fn(),
      ready: vi.fn(async () => true)
    })
    const post = async (path: string, body: Record<string, unknown>, token = 'deploy-token') =>
      await relay.request(path, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, ...body })
      })
    return { post, fake }
  }

  it('answers counts and a cursor, deploy identity only', async () => {
    const { post } = await app([{ userId: 'user-a', relayHostId: host(1) }, { userId: 'user-b', relayHostId: host(2) }])
    expect((await post('/v1/admin/edge-host-census', {}, 'other-token')).status).toBe(401)
    const first = await post('/v1/admin/edge-host-census', { limit: 1 })
    expect(first.status).toBe(200)
    const body = (await first.json()) as { rows: number; cursor: string; objectRow: Record<string, number> }
    expect(body).toMatchObject({ v: 1, rows: 1, objectRow: { missing: 1 } })
    expect(JSON.stringify(body)).not.toMatch(/user-|censushost/)
    const second = (await (await post('/v1/admin/edge-host-census', { limit: 1, cursor: body.cursor })).json()) as { rows: number; cursor: string | null }
    expect(second).toMatchObject({ rows: 1, cursor: null })
  })

  it('refuses the monitor, capacity and fence identities on both routes, before any edge call', async () => {
    const { post, fake } = await app([{ userId: 'user-a', relayHostId: host(1) }])
    for (const token of ['monitor-token', 'capacity-token', 'fence-token', 'unknown-token']) {
      const census = await post('/v1/admin/edge-host-census', {}, token)
      const backfill = await post('/v1/admin/edge-host-index-backfill', { confirmation: 'INDEX_EDGE_HOSTS' }, token)
      expect([401, 403]).toContain(census.status)
      expect([401, 403]).toContain(backfill.status)
    }
    expect(fake.calls).toEqual([])
  })

  it('refuses a bad body, a foreign cursor, a page or rate past the cap', async () => {
    const { post } = await app([])
    expect((await post('/v1/admin/edge-host-census', { limit: 51 })).status).toBe(400)
    expect((await post('/v1/admin/edge-host-census', { ratePerSecond: 21 })).status).toBe(400)
    expect((await post('/v1/admin/edge-host-census', { cursor: 'not-a-cursor' })).status).toBe(400)
    expect((await post('/v1/admin/edge-host-census', { confirmation: 'INDEX_EDGE_HOSTS' })).status).toBe(400)
  })

  it('the backfill needs its typed confirmation', async () => {
    const { post, fake } = await app([{ userId: 'user-a', relayHostId: host(1) }])
    expect((await post('/v1/admin/edge-host-index-backfill', {})).status).toBe(400)
    expect((await post('/v1/admin/edge-host-index-backfill', { confirmation: 'yes' })).status).toBe(400)
    expect(fake.admin.indexHost).not.toHaveBeenCalled()
    const done = (await (await post('/v1/admin/edge-host-index-backfill', { confirmation: 'INDEX_EDGE_HOSTS' })).json()) as {
      index: Record<string, number>
    }
    expect(done.index).toEqual({ indexed_now: 1 })
  })

  it('names an edge without inspect, and a director without the edge', async () => {
    const { post } = await app([{ userId: 'user-a', relayHostId: host(1) }], fakeAdmin({ inspectStatus: 404 }))
    const response = await post('/v1/admin/edge-host-census', {})
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'edge_inspect_unavailable' })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bare = createRelayApp(config(), { store: {} as never, assignments: {} as never, drain: vi.fn(), ready: vi.fn(async () => true) })
    const refused = await bare.request('/v1/admin/edge-host-census', {
      method: 'POST',
      headers: { authorization: 'Bearer deploy-token', 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1 })
    })
    expect(refused.status).toBe(409)
  })
})

describe('edge admin client: inspect, list-hosts, index-host', () => {
  const client = (answer: (op: string) => Response, seen: { op: string; body: unknown; token: string }[] = []) =>
    createEdgeAdmin({
      cellUrl: 'https://edge.relay.example.test',
      signingKey: KEY,
      issuer: 'https://relay.example.test',
      fetch: async (url, init) => {
        const op = String(url).split('/').at(-1)!
        const token = String((init!.headers as Record<string, string>).authorization).replace('Bearer ', '')
        seen.push({ op, body: JSON.parse(String(init!.body)), token })
        return answer(op)
      }
    })
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

  it('signs each op for itself and reads its answers', async () => {
    const seen: { op: string; body: unknown; token: string }[] = []
    const admin = client(
      (op) =>
        op === 'inspect'
          ? json(assigned(3))
          : op === 'list-hosts'
            ? json({ relayHostIds: [host(1)] })
            : json({ outcome: 'indexed' }),
      seen
    )
    expect(await admin.inspect({ relayHostId: host(1), userId: 'u' })).toEqual(assigned(3))
    expect(await admin.listHosts('u')).toEqual([host(1)])
    expect(await admin.indexHost('u', host(2))).toBe('indexed')
    expect(seen.map((call) => [call.op, call.body])).toEqual([
      ['inspect', { relayHostId: host(1), userId: 'u' }],
      ['list-hosts', { userId: 'u' }],
      ['index-host', { userId: 'u', relayHostId: host(2) }]
    ])
    for (const call of seen) {
      const { payload } = await jwtVerify(call.token, KEY, { audience: EDGE_ADMIN_AUDIENCE })
      expect(payload.op).toBe(call.op)
    }
  })

  it('an edge without the index answers null; without inspect, status_404; a bad answer throws', async () => {
    const missing = client(() => new Response(null, { status: 404 }))
    expect(await missing.listHosts('u')).toBeNull()
    expect(await missing.indexHost('u', host(1))).toBeNull()
    await expect(missing.inspect({ relayHostId: host(1), userId: 'u' })).rejects.toThrow('relay_edge_admin_unavailable:status_404')
    const odd = client(() => json({ outcome: 'assigned', assignmentEpoch: 'x' }))
    await expect(odd.inspect({ relayHostId: host(1), userId: 'u' })).rejects.toThrow('inspect_answer')
    await expect(odd.listHosts('u')).rejects.toThrow('list_hosts_answer')
    await expect(client(() => json({ outcome: 'replay' }, 409)).indexHost('u', host(1))).rejects.toThrow('index_host_answer')
  })
})
