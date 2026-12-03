import { describe, expect, it } from 'vitest'
import {
  EMPTY_HOTEL_SEATING,
  normalizeHotelSeating
} from '../../../../../shared/hotel/hotel-seating-state'
import { assignHotelSeats, type HotelSeatRequest } from './hotel-seating'

const DAY = 24 * 60 * 60 * 1000

function seatsOf(state: ReturnType<typeof assignHotelSeats>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(state.seats).map(([key, seat]) => [key, `${seat.zone}#${seat.slot}`])
  )
}

describe('assignHotelSeats', () => {
  it('never moves a seated resident as others arrive, leave and the tab reopens', () => {
    const a: HotelSeatRequest = { key: 'a', zone: 'orca', cluster: 'main' }
    const b: HotelSeatRequest = { key: 'b', zone: 'orca', cluster: 'main' }
    const c: HotelSeatRequest = { key: 'c', zone: 'orca', cluster: 'feature' }
    const d: HotelSeatRequest = { key: 'd', zone: 'orca', cluster: 'main' }
    const first = assignHotelSeats(EMPTY_HOTEL_SEATING, [a, b, c], 0)
    expect(seatsOf(first)).toEqual({ a: 'orca#0', b: 'orca#1', c: 'orca#4' })

    // b leaves; d of the same worktree takes the vacated desk; a and c stay put.
    const second = assignHotelSeats(first, [a, c, d], 1000)
    expect(seatsOf(second)).toEqual({ a: 'orca#0', c: 'orca#4', d: 'orca#1' })

    // Reopening reads the stored state back and seats everyone where they were.
    const reopened = normalizeHotelSeating(JSON.parse(JSON.stringify(second)))
    expect(seatsOf(assignHotelSeats(reopened, [c, a, d], 2000))).toEqual(seatsOf(second))
    expect(reopened.zones).toEqual(second.zones)
  })

  it('seats a subagent beside its parent and forgets departed desks after a week', () => {
    const parent: HotelSeatRequest = { key: 'p', zone: 'orca', cluster: 'main' }
    const other: HotelSeatRequest = { key: 'o', zone: 'orca', cluster: 'other' }
    const child: HotelSeatRequest = {
      key: 'p|sub:1',
      zone: 'orca',
      cluster: 'main',
      parentKey: 'p'
    }
    const state = assignHotelSeats(EMPTY_HOTEL_SEATING, [parent, other, child], 0)
    expect(seatsOf(state)).toEqual({ o: 'orca#0', p: 'orca#4', 'p|sub:1': 'orca#5' })
    const later = assignHotelSeats(state, [parent], 8 * DAY)
    expect(seatsOf(later)).toEqual({ p: 'orca#4' })
  })

  it('gives every present resident a distinct desk with no cap, and caps only departed ones', () => {
    const present = Array.from({ length: 2001 }, (_, i): HotelSeatRequest => ({
      key: `r${i}`,
      zone: i % 2 === 0 ? 'orca' : 'web',
      cluster: `wt${i % 7}`
    }))
    const state = assignHotelSeats(EMPTY_HOTEL_SEATING, present, 0)
    expect(Object.keys(state.seats)).toHaveLength(2001)
    expect(new Set(Object.values(seatsOf(state))).size).toBe(2001)
    // Still all seated after a reopen, with nobody moved.
    const again = assignHotelSeats(
      normalizeHotelSeating(JSON.parse(JSON.stringify(state))),
      present,
      1000
    )
    expect(seatsOf(again)).toEqual(seatsOf(state))

    // 2001 departed + 1 present: the present one is kept and departed bookkeeping is bounded.
    const newcomer: HotelSeatRequest = { key: 'new', zone: 'docs', cluster: 'main' }
    const afterLeave = assignHotelSeats(again, [newcomer], 2000)
    expect(afterLeave.seats.new).toEqual({ zone: 'docs', slot: 0, seenAt: 2000 })
    expect(Object.keys(afterLeave.seats)).toHaveLength(2001)
    // Zones are pruned from the kept seats, so every kept seat's zone still has a position.
    for (const seat of Object.values(afterLeave.seats)) {
      expect(afterLeave.zones[seat.zone]).toBeTypeOf('number')
    }
  })

  it('changes the stored seating only when someone sits, leaves or is forgotten', () => {
    const a: HotelSeatRequest = { key: 'a', zone: 'orca', cluster: 'main' }
    const first = assignHotelSeats(EMPTY_HOTEL_SEATING, [a], 0)
    // Re-observing the same residents, even many clock ticks later, keeps the same object.
    expect(assignHotelSeats(first, [a], 15_000)).toBe(first)
    expect(assignHotelSeats(first, [a], 59 * 60 * 1000)).toBe(first)
    // An hour on, the last-seen time is refreshed so a week's retention counts from now.
    expect(assignHotelSeats(first, [a], 60 * 60 * 1000).seats.a.seenAt).toBe(60 * 60 * 1000)
    // A newcomer changes it.
    const b: HotelSeatRequest = { key: 'b', zone: 'orca', cluster: 'main' }
    expect(assignHotelSeats(first, [a, b], 15_000)).not.toBe(first)
  })

  it('keeps a large office’s remembered positions across a reopen, whatever their size', () => {
    // 300 project positions, and desks far down a lane whose earlier sitters have long gone: all
    // legitimate, and none may move because the numbers are large.
    const zones: Record<string, number> = {}
    const seats: Record<string, { zone: string; slot: number; seenAt: number }> = {}
    const present: HotelSeatRequest[] = []
    for (let i = 0; i < 300; i += 1) {
      zones[`p${i}`] = i
      seats[`r${i}`] = { zone: `p${i}`, slot: i * 17, seenAt: 0 }
      present.push({ key: `r${i}`, zone: `p${i}`, cluster: 'main' })
    }
    seats.deep = { zone: 'p0', slot: 5_000, seenAt: 0 }
    seats.deeper = { zone: 'p299', slot: 1_000_000_000, seenAt: 0 }
    present.push({ key: 'deep', zone: 'p0', cluster: 'main' })
    present.push({ key: 'deeper', zone: 'p299', cluster: 'far' })
    const stored = normalizeHotelSeating(JSON.parse(JSON.stringify({ zones, seats })))
    expect(stored).toEqual({ zones, seats })
    // Reopening seats everyone where they were: the stored seating is returned unchanged.
    expect(assignHotelSeats(stored, present, 1000)).toBe(stored)
    // A newcomer beside the deepest desk sits next to it, found without scanning a billion desks.
    const next = assignHotelSeats(
      stored,
      [...present, { key: 'beside', zone: 'p299', cluster: 'far' }],
      1000
    )
    expect(next.seats.beside).toEqual({ zone: 'p299', slot: 1_000_000_001, seenAt: 1000 })
    expect(next.seats.deeper).toEqual(seats.deeper)
  })

  it('repairs two zones remembered at one position, keeping every desk', () => {
    const stored = normalizeHotelSeating({
      zones: { orca: 0, web: 0 },
      seats: { a: { zone: 'orca', slot: 0, seenAt: 0 }, b: { zone: 'web', slot: 0, seenAt: 0 } }
    })
    const state = assignHotelSeats(
      stored,
      [
        { key: 'a', zone: 'orca', cluster: 'main' },
        { key: 'b', zone: 'web', cluster: 'main' }
      ],
      0
    )
    // The first zone by key keeps its position; the other moves to a free one, desks unchanged.
    expect(state.zones).toEqual({ orca: 0, web: 1 })
    expect(seatsOf(state)).toEqual({ a: 'orca#0', b: 'web#0' })
  })
})
