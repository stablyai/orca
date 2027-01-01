import { describe, expect, it, vi } from 'vitest'
import { SHADOW_SEAT_OUTRANK_SKEW_MS } from './shadow-seat.js'
import { ShadowSeatDirectory } from './shadow-seat-directory.js'
import { startShadowSeatPoller, type SeatFeedCell } from './shadow-seat-poller.js'
import type { SeatFeedResponse } from './seat-feed-schema.js'

const INCARNATION = '11111111-1111-4111-8111-111111111111'
const CELLS: SeatFeedCell[] = [
  {
    cellId: 'cell-a',
    cellUrl: 'https://cell-a.example.test',
    region: 'us-central1',
    heartbeatExpiresAt: 2_000_000_000_000,
    requiredForComplete: true
  },
  {
    cellId: 'cell-b',
    cellUrl: 'https://cell-b.example.test',
    region: 'asia-east2',
    heartbeatExpiresAt: 2_000_000_000_000,
    requiredForComplete: true
  }
]

function feed(overrides: Partial<SeatFeedResponse> = {}): SeatFeedResponse {
  return { v: 1, cellId: 'cell-a', incarnation: INCARNATION, seq: 0, at: 1, ...overrides }
}

function seat(relayHostId: string, generation = 1) {
  return { userId: 'user-a', relayHostId, epoch: 3, generation, state: 'active', joinedAt: 1 }
}

function change(
  seq: number,
  kind: string,
  relayHostId: string,
  generation = 1,
  closeCode?: number
) {
  return { seq, kind, userId: 'user-a', relayHostId, epoch: 3, generation, closeCode, at: 50 + seq }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

type Responder = (url: URL) => Response | Promise<Response>

function poller(
  responders: Record<string, Responder>,
  cells: 'all' | string[] = 'all',
  listCells: () => Promise<SeatFeedCell[]> = async () => CELLS
) {
  let now = 1_000
  const requests: URL[] = []
  const identityToken = vi.fn(async () => 'token-1')
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input))
    requests.push(url)
    const responder = responders[url.hostname.split('.')[0] ?? '']
    if (!responder) {
      throw new Error('unreachable')
    }
    return await responder(url)
  })
  const started = startShadowSeatPoller(
    {
      role: 'director',
      rehomeAudience: 'https://relay.example.test/rehome',
      shadowSeatFeedCells: cells
    },
    {
      listCells,
      fetch: fetchImpl,
      identityToken,
      now: () => now,
      pollMs: 3_600_000,
      log: () => undefined
    }
  )
  if (!started) {
    throw new Error('poller not started')
  }
  return {
    ...started,
    requests,
    identityToken,
    advance: (ms: number) => {
      now += ms
    }
  }
}

describe('startShadowSeatPoller', () => {
  it('resyncs from a full snapshot when the cell restarts with a new incarnation', async () => {
    let call = 0
    const cell = poller(
      {
        'cell-a': () => {
          call += 1
          if (call === 1) {
            return json(feed({ seq: 2, full: [seat('host-1'), seat('host-2')] }))
          }
          return json(feed({ incarnation: 'restarted', seq: 1, full: [seat('host-2', 1)] }))
        }
      },
      ['cell-a']
    )
    await cell.tick()
    await cell.tick()
    cell.stop()
    expect(cell.directory.seatsOf('user-a', 'host-1')).toEqual([])
    expect(cell.directory.recentlyLeftOf('user-a', 'host-1', 1_000)).toMatchObject([
      { cellId: 'cell-a', resync: true }
    ])
    expect(cell.directory.since('cell-a')).toBe('restarted:1')
  })

  it('asks for a full snapshot after a gap in the change sequence', async () => {
    let call = 0
    const cell = poller(
      {
        'cell-a': () => {
          call += 1
          if (call === 1) {
            return json(feed({ seq: 2, full: [seat('host-1')] }))
          }
          return json(feed({ seq: 9, changes: [change(9, 'join', 'host-9')] }))
        }
      },
      ['cell-a']
    )
    await cell.tick()
    await cell.tick()
    await cell.tick()
    cell.stop()
    expect(cell.directory.seatsOf('user-a', 'host-9')).toEqual([])
    expect(cell.directory.seatsOf('user-a', 'host-1')).toHaveLength(1)
    expect(cell.requests[2]?.searchParams.has('since')).toBe(false)
  })

  it('returns a drain-only seat to active, and ignores active for an older generation', () => {
    const directory = new ShadowSeatDirectory()
    directory.setCells(['cell-a'])
    directory.apply('cell-a', feed({ seq: 1, full: [seat('host-1', 2)] }), 10)
    directory.apply(
      'cell-a',
      feed({
        seq: 4,
        changes: [
          change(2, 'drain-only', 'host-1', 2),
          change(3, 'active', 'host-1', 2),
          change(4, 'active', 'host-9', 1)
        ]
      }),
      11
    )
    expect(directory.seatsOf('user-a', 'host-1')).toMatchObject([{ state: 'active' }])
    expect(directory.seatsOf('user-a', 'host-9')).toEqual([])
    directory.apply(
      'cell-a',
      feed({
        seq: 6,
        changes: [change(5, 'drain-only', 'host-1', 2), change(6, 'active', 'host-1', 1)]
      }),
      12
    )
    expect(directory.seatsOf('user-a', 'host-1')).toMatchObject([{ state: 'drain-only' }])
  })

  it('applies a change only at or above the seat generation', () => {
    const directory = new ShadowSeatDirectory()
    directory.setCells(['cell-a'])
    directory.apply('cell-a', feed({ seq: 1, full: [seat('host-1', 2)] }), 10)
    directory.apply(
      'cell-a',
      feed({
        seq: 3,
        changes: [change(2, 'join', 'host-1', 1), change(3, 'drain-only', 'host-1', 1)]
      }),
      11
    )
    expect(directory.seatsOf('user-a', 'host-1')).toMatchObject([
      { generation: 2, state: 'active' }
    ])
    directory.apply(
      'cell-a',
      feed({
        seq: 5,
        changes: [change(4, 'drain-only', 'host-9'), change(5, 'leave', 'host-1', 3)]
      }),
      12
    )
    expect(directory.seatsOf('user-a', 'host-1')).toEqual([])
    expect(directory.seatsOf('user-a', 'host-9')).toEqual([])
  })

  it('keeps seats as unverifiable through timeouts and errors, never as gone', async () => {
    let call = 0
    const cell = poller(
      {
        'cell-a': () => {
          call += 1
          if (call === 1) {
            return json(feed({ seq: 1, full: [seat('host-1')] }))
          }
          if (call === 2) {
            throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
          }
          return json({ error: 'unavailable' }, 503)
        }
      },
      ['cell-a']
    )
    await cell.tick()
    await cell.tick()
    expect(cell.directory.cellState('cell-a')).toMatchObject({
      status: 'unverifiable',
      lastFailure: 'timeout'
    })
    await cell.tick()
    cell.stop()
    expect(cell.directory.cellState('cell-a')).toMatchObject({
      status: 'unverifiable',
      lastFailure: 'status_503'
    })
    expect(cell.directory.seatsOf('user-a', 'host-1')).toHaveLength(1)
    expect(cell.directory.since('cell-a')).toBe(`${INCARNATION}:1`)
  })
})

describe('ShadowSeatDirectory.onOutranked', () => {
  const reserve = { generation: 3, flags: { admitMode: 'reserve' } }
  const full = (
    cellId: string,
    epoch: number,
    joinedAt: number,
    flags = reserve,
    state = 'active'
  ) =>
    feed({
      cellId,
      seq: 1,
      flagsApplied: flags,
      full: [{ userId: 'user-a', relayHostId: 'host-1', epoch, generation: 1, state, joinedAt }]
    })
  const directory = () => {
    const map = new ShadowSeatDirectory()
    map.setCells(['cell-a', 'cell-b'])
    const outranked: unknown[] = []
    map.onOutranked = (seat) => outranked.push(seat)
    return { map, outranked }
  }
  const halfOpen = {
    cellId: 'cell-a',
    userId: 'user-a',
    relayHostId: 'host-1',
    epoch: 3,
    joinedAt: 10,
    byCellId: 'cell-b'
  }

  it('reports a reserve seat a later, newer join elsewhere outranks, in either feed order', () => {
    const first = directory()
    first.map.apply('cell-a', full('cell-a', 3, 10), 100)
    first.map.apply('cell-b', full('cell-b', 4, 2_000), 101)
    expect(first.outranked).toEqual([halfOpen])
    const reversed = directory()
    reversed.map.apply('cell-b', full('cell-b', 4, 2_000), 100)
    reversed.map.apply('cell-a', full('cell-a', 3, 10), 101)
    expect(reversed.outranked).toEqual([halfOpen])
    const justPastSkew = directory()
    justPastSkew.map.apply('cell-a', full('cell-a', 3, 10), 100)
    justPastSkew.map.apply('cell-b', full('cell-b', 4, 11 + SHADOW_SEAT_OUTRANK_SKEW_MS), 101)
    expect(justPastSkew.outranked).toEqual([halfOpen])
  })
})
