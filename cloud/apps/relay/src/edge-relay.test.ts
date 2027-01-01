import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import { openInMemoryRelayDatabase } from './database/open-relay-database.js'
import { createEdgeAdmin } from './edge-admin-client.js'
import { EDGE_CELL_ID, EdgeAssignments } from './edge-relay.js'
import { placeOnEdge } from './routes/assign-edge-placement.js'

const HOST = 'abcdefghijklmnop'
const OWNER = { userId: 'user-1', relayHostId: HOST }
const OTHER = { userId: 'user-2', relayHostId: HOST }

// The real director side against an edge that answers `answers` in turn.
async function director(...answers: { status: number; body: unknown }[]) {
  const database = await openInMemoryRelayDatabase()
  const calls: { op: string; body: Record<string, unknown> }[] = []
  const admin = createEdgeAdmin({
    cellUrl: 'https://edge.example.test',
    signingKey: new TextEncoder().encode('k'.repeat(32)),
    issuer: 'https://director.example.test',
    fetch: async (url, init) => {
      calls.push({
        op: String(url).split('/').at(-1)!,
        body: JSON.parse(String(init?.body)) as Record<string, unknown>
      })
      const answer = answers.shift()!
      return Response.json(answer.body, { status: answer.status })
    }
  })
  const edge = new EdgeAssignments(
    database,
    {
      cellUrl: 'https://edge.example.test',
      rolloutPercent: 100,
      allowHosts: new Set([HOST]),
      denyHosts: new Set(),
      regions: new Set()
    },
    () => 1_000,
    admin
  )
  await edge.ensureEdgeCell()
  const place = (userId: string, cellId: string, epoch: number) =>
    database.query(
      `INSERT INTO relay_assignments
       (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
        reserved_controls, reserved_splices, reserved_invites, pending_installs,
        pending_confirmations, migration_leases)
       VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0)`,
      [userId, HOST, cellId, epoch]
    )
  const pair = (userId: string, id: string) =>
    database.query(
      `INSERT INTO relay_devices (user_id, relay_host_id, relay_device_id, current_hash,
         current_version, current_expires_at, updated_at) VALUES (?, ?, ?, ?, 1, 9000, 0)`,
      [userId, HOST, id, `hash-${id}`]
    )
  const phones = async () =>
    (
      await database.query(`SELECT relay_device_id FROM relay_devices ORDER BY relay_device_id`)
    ).map((row) => row.relay_device_id)
  return { database, edge, calls, place, pair, phones }
}

it('a host another account holds on the edge is refused 403 once: no second epoch, no row', async () => {
  const d = await director({ status: 409, body: { outcome: 'owner_conflict' } })
  const app = new Hono().post('/v1/assign', async (context) => {
    const placement = await placeOnEdge(
      context,
      { edgeAssignments: d.edge },
      { identity: OTHER, requestedRegion: undefined, reportsRegion: false, hinted: false }
    )
    return placement.kind === 'rejected' ? placement.response : context.json(placement)
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const response = await app.request('/v1/assign', { method: 'POST' })
  warn.mockRestore()
  expect(response.status).toBe(403)
  expect(response.headers.get('retry-after')).toBeNull()
  expect(await response.json()).toEqual({ error: 'host_owner_conflict' })
  expect(d.calls.map(({ op, body }) => [op, body.userId, body.assignmentEpoch])).toEqual([
    ['assign', 'user-2', 1]
  ])
  expect(await d.database.query(`SELECT user_id FROM relay_assignments`)).toEqual([])
})

it('leaving the edge names the account, and a mismatch drops only its own devices', async () => {
  const d = await director({ status: 409, body: { outcome: 'mismatch' } })
  await d.place(OTHER.userId, EDGE_CELL_ID, 3)
  await d.pair(OWNER.userId, 'owner-phone')
  await d.pair(OTHER.userId, 'other-phone')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  // Not left: no fence follows, since the edge claims nothing for this account.
  expect(await d.edge.leaveEdge(OTHER)).toBe(false)
  warn.mockRestore()
  expect(d.calls).toEqual([{ op: 'export', body: OTHER }])
  expect(await d.phones()).toEqual(['owner-phone'])
})

it('an edge that does not know the account field yet delays the leave without dropping devices', async () => {
  const d = await director({ status: 400, body: null })
  await d.place(OWNER.userId, EDGE_CELL_ID, 3)
  await d.pair(OWNER.userId, 'owner-phone')
  await expect(d.edge.leaveEdge(OWNER)).rejects.toMatchObject({ detail: 'export_busy' })
  expect(await d.phones()).toEqual(['owner-phone'])
})

it('a fence refused because another account holds the host is not queued for retry', async () => {
  const d = await director({ status: 409, body: { outcome: 'owner_conflict' } })
  expect(await d.edge.fenceAway(OTHER, 'us-c1', 4)).toBe(false)
  expect(d.calls).toHaveLength(1)
  expect(await d.database.query(`SELECT user_id FROM relay_edge_fence_pending`)).toEqual([])
})
