import { describe, expect, it } from 'vitest'
import {
  HOTEL_STROLL_MS,
  hotelStrollSpot,
  layoutHotelOffice,
  type HotelOfficeLayout
} from './hotel-office-layout'
import type { HotelResident } from './hotel-residents'
import {
  EMPTY_HOTEL_SEATING,
  type HotelSeatingState
} from '../../../../../shared/hotel/hotel-seating-state'
import { assignHotelSeats } from './hotel-seating'

function resident(key: string, project: string, worktree: string): HotelResident {
  return {
    key,
    kind: 'session',
    hostId: 'local',
    name: key,
    fullName: key,
    state: 'working',
    reason: 'working',
    task: null,
    agentType: 'claude',
    projectId: project,
    projectName: project,
    worktreeId: worktree,
    worktreeName: worktree,
    workspaceKind: 'worktree',
    paneCount: 1,
    reveal: { worktreeId: worktree, tabId: key, leafId: null, executionHostId: 'local' },
    addresses: { orcaSessionIds: [key], terminalHandles: [], paneKeys: [] }
  }
}

function population(counts: Record<string, number>): HotelResident[] {
  return Object.entries(counts).flatMap(([project, count]) =>
    Array.from({ length: count }, (_, i) =>
      resident(`${project}-${i}`, project, `${project}-wt${i % 3}`)
    )
  )
}

function lay(
  previous: HotelSeatingState,
  residents: HotelResident[],
  now: number
): { seating: HotelSeatingState; layout: HotelOfficeLayout } {
  const seating = assignHotelSeats(
    previous,
    residents.map((r) => ({ key: r.key, zone: r.projectId, cluster: r.worktreeId })),
    now
  )
  const names = new Map(residents.map((r) => [r.projectId, r.projectName]))
  return { seating, layout: layoutHotelOffice(residents, seating, names) }
}

function tiles(layout: HotelOfficeLayout): Map<string, string> {
  return new Map([...layout.stations].map(([key, s]) => [key, `${s.tx},${s.ty}`]))
}

function expectNoOverlaps(layout: HotelOfficeLayout): void {
  const positions = [...tiles(layout).values()]
  expect(new Set(positions).size).toBe(positions.length)
  const zones = [...layout.zones].sort((a, b) => a.tx - b.tx)
  for (let i = 1; i < zones.length; i += 1) {
    expect(zones[i].tx).toBeGreaterThanOrEqual(zones[i - 1].tx + zones[i - 1].width)
  }
  for (const s of layout.stations.values()) {
    expect(s.tx).toBeLessThan(layout.width)
    expect(s.ty).toBeLessThan(layout.depth)
  }
}

describe('layoutHotelOffice', () => {
  it('keeps every present desk on its tile when a project leaves', () => {
    const first = lay(EMPTY_HOTEL_SEATING, population({ a: 1, b: 1, c: 1, d: 1 }), 0)
    const before = tiles(first.layout)
    const second = lay(first.seating, population({ b: 1, c: 1, d: 1 }), 1000)
    for (const [key, tile] of tiles(second.layout)) {
      expect(tile).toBe(before.get(key))
    }
  })

  it('keeps 100+ desks on their tiles across departure, growth and arrival', () => {
    const start = population({ a: 20, b: 6, c: 30, d: 9, e: 40 })
    expect(start).toHaveLength(105)
    const first = lay(EMPTY_HOTEL_SEATING, start, 0)
    expectNoOverlaps(first.layout)
    const before = tiles(first.layout)
    const amenitiesBefore = first.layout.amenities

    // a leaves, b grows by many rows, a new project f arrives, e shrinks.
    const next = population({ b: 45, c: 30, d: 9, e: 25, f: 12 })
    const second = lay(first.seating, next, 1000)
    expectNoOverlaps(second.layout)
    let unchanged = 0
    for (const [key, tile] of tiles(second.layout)) {
      if (before.has(key)) {
        expect(tile).toBe(before.get(key))
        unchanged += 1
      }
    }
    expect(unchanged).toBe(6 + 30 + 9 + 25)
    expect(second.layout.stations.size).toBe(next.length)
    expect(second.layout.amenities).toEqual(amenitiesBefore)

    // Everyone still sits where they did after a third pass where a returns.
    const third = lay(second.seating, [...next, ...population({ a: 20 })], 2000)
    expectNoOverlaps(third.layout)
    for (const [key, tile] of tiles(second.layout)) {
      expect(tiles(third.layout).get(key)).toBe(tile)
    }
  })

  it('lets 100+ idle residents stroll without ever standing on a desk or another stroller', () => {
    const { layout } = lay(EMPTY_HOTEL_SEATING, population({ a: 40, b: 33, c: 32 }), 0)
    const desks = new Set(tiles(layout).values())
    const zoneOf = new Map(layout.zones.map((zone) => [zone.id, zone]))
    for (const now of [0, HOTEL_STROLL_MS / 3, HOTEL_STROLL_MS * 7.5]) {
      const spots = new Set<string>()
      for (const station of layout.stations.values()) {
        const spot = hotelStrollSpot(station, now, false)
        const zone = zoneOf.get(station.zone)!
        const tile = `${Math.floor(spot.tx)},${Math.floor(spot.ty)}`
        expect(desks.has(tile)).toBe(false)
        expect(spots.has(tile)).toBe(false)
        spots.add(tile)
        expect(spot.tx).toBeGreaterThan(zone.tx)
        expect(spot.tx).toBeLessThan(zone.tx + zone.width)
        expect(spot.ty).toBeLessThan(zone.ty + zone.depth)
        // It strolls on at its own next period, and holds still when motion is reduced.
        expect(spot.nextAt).toBeGreaterThan(now)
        expect(hotelStrollSpot(station, spot.nextAt!, false)).not.toMatchObject({
          tx: spot.tx,
          ty: spot.ty
        })
        expect(hotelStrollSpot(station, now, true)).toEqual(
          hotelStrollSpot(station, now + HOTEL_STROLL_MS * 3, true)
        )
      }
      expect(spots.size).toBe(105)
    }
  })
})
