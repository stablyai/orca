// Stable desks: a seated resident keeps its desk across arrivals, departures and reopening; newcomers take
// free or vacated desks beside their worktree (or their parent) and nobody already seated is moved.
import type { HotelSeat, HotelSeatingState } from '../../../../../shared/hotel/hotel-seating-state'

/** Desks per row in a project's desk area. */
export const HOTEL_ZONE_COLUMNS = 4
/** Departed residents' desks are remembered this long, so a returning session sits where it sat. */
const DEPARTED_SEAT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/** Bounds the bookkeeping for departed residents only; everyone present always has a desk. */
const MAX_REMEMBERED_DEPARTED_SEATS = 2000
/** A present resident's last-seen time is refreshed this coarsely, so the stored seating changes when
 *  someone sits, leaves or is forgotten, not on every observed clock tick. */
const SEEN_REFRESH_MS = 60 * 60 * 1000

export type HotelSeatRequest = {
  key: string
  zone: string
  /** Residents of one worktree sit together. */
  cluster: string
  /** A subagent sits beside its parent. */
  parentKey?: string
}

function slotDistance(a: number, b: number): number {
  const dx = (a % HOTEL_ZONE_COLUMNS) - (b % HOTEL_ZONE_COLUMNS)
  const dy = Math.floor(a / HOTEL_ZONE_COLUMNS) - Math.floor(b / HOTEL_ZONE_COLUMNS)
  return Math.abs(dx) + Math.abs(dy) * 2
}

function rowOf(slot: number): number {
  return Math.floor(slot / HOTEL_ZONE_COLUMNS)
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Seat everyone present; a pure function of the previous state, so reopening reproduces it. */
export function assignHotelSeats(
  previous: HotelSeatingState,
  requests: readonly HotelSeatRequest[],
  now: number
): HotelSeatingState {
  const zones = { ...previous.zones }
  const seats: Record<string, HotelSeat> = { ...previous.seats }
  const occupied = new Map<string, Map<number, string>>()
  const clusterSlots = new Map<string, number[]>()
  const occupy = (zone: string, slot: number, request: HotelSeatRequest): void => {
    let byZone = occupied.get(zone)
    if (!byZone) {
      byZone = new Map()
      occupied.set(zone, byZone)
    }
    byZone.set(slot, request.key)
    const clusterKey = `${zone}\u0000${request.cluster}`
    clusterSlots.set(clusterKey, [...(clusterSlots.get(clusterKey) ?? []), slot])
  }
  const ordered = [...requests].sort((a, b) => compareKeys(a.key, b.key))
  const newcomers: HotelSeatRequest[] = []
  // Keep every remembered desk in its zone; a collision (corrupt or merged state) seats the first key.
  for (const request of ordered) {
    const seat = previous.seats[request.key]
    if (seat && seat.zone === request.zone && !occupied.get(seat.zone)?.has(seat.slot)) {
      occupy(seat.zone, seat.slot, request)
      if (now - seat.seenAt >= SEEN_REFRESH_MS) {
        seats[request.key] = { ...seat, seenAt: now }
      }
    } else {
      newcomers.push(request)
    }
  }
  const usedZoneIndexes = new Set(Object.values(zones))
  for (const request of ordered) {
    if (zones[request.zone] === undefined) {
      let index = 0
      while (usedZoneIndexes.has(index)) {
        index += 1
      }
      zones[request.zone] = index
      usedZoneIndexes.add(index)
    }
  }
  // Parents first so a subagent can sit beside a parent seated this pass.
  newcomers.sort(
    (a, b) =>
      Number(Boolean(a.parentKey)) - Number(Boolean(b.parentKey)) || compareKeys(a.key, b.key)
  )
  for (const request of newcomers) {
    const taken = occupied.get(request.zone) ?? new Map<number, string>()
    const parentSeat = request.parentKey ? seats[request.parentKey] : undefined
    const anchors =
      parentSeat &&
      parentSeat.zone === request.zone &&
      taken.get(parentSeat.slot) === request.parentKey
        ? [parentSeat.slot]
        : (clusterSlots.get(`${request.zone}\u0000${request.cluster}`) ?? [])
    const slot = anchors.length > 0 ? nearestFreeSlot(taken, anchors) : firstFreshRowSlot(taken)
    // A departed resident remembered at this desk gives it up.
    for (const [key, seat] of Object.entries(seats)) {
      if (seat.zone === request.zone && seat.slot === slot && key !== request.key) {
        delete seats[key]
      }
    }
    seats[request.key] = { zone: request.zone, slot, seenAt: now }
    occupy(request.zone, slot, request)
  }
  const present = new Set(requests.map((request) => request.key))
  const kept = pruneDepartedSeats(seats, present, now)
  const next = { zones: pruneZones(zones, kept), seats: kept }
  // Unchanged seating keeps its identity, so nothing re-renders or persists for nothing.
  return sameEntries(next.zones, previous.zones, (a, b) => a === b) &&
    sameEntries(next.seats, previous.seats, sameSeat)
    ? previous
    : next
}

function sameSeat(a: HotelSeat, b: HotelSeat): boolean {
  return a.zone === b.zone && a.slot === b.slot && a.seenAt === b.seenAt
}

function sameEntries<T>(
  a: Record<string, T>,
  b: Record<string, T>,
  same: (x: T, y: T) => boolean
): boolean {
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  )
}

function nearestFreeSlot(taken: ReadonlyMap<number, string>, anchors: readonly number[]): number {
  const limit = Math.max(...anchors, ...taken.keys(), 0) + HOTEL_ZONE_COLUMNS * 2
  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (let slot = 0; slot <= limit; slot += 1) {
    if (taken.has(slot)) {
      continue
    }
    const distance = Math.min(...anchors.map((anchor) => slotDistance(slot, anchor)))
    if (distance < bestDistance) {
      best = slot
      bestDistance = distance
    }
  }
  return best
}

/** A new worktree starts on a row of its own. */
function firstFreshRowSlot(taken: ReadonlyMap<number, string>): number {
  const occupiedRows = new Set([...taken.keys()].map(rowOf))
  let row = 0
  while (occupiedRows.has(row)) {
    row += 1
  }
  return row * HOTEL_ZONE_COLUMNS
}

function pruneDepartedSeats(
  seats: Record<string, HotelSeat>,
  present: ReadonlySet<string>,
  now: number
): Record<string, HotelSeat> {
  const entries = Object.entries(seats)
  const departed = entries.filter(
    ([key, seat]) => !present.has(key) && now - seat.seenAt <= DEPARTED_SEAT_RETENTION_MS
  )
  departed.sort(([, a], [, b]) => b.seenAt - a.seenAt)
  return Object.fromEntries([
    ...entries.filter(([key]) => present.has(key)),
    ...departed.slice(0, MAX_REMEMBERED_DEPARTED_SEATS)
  ])
}

/** A zone nobody remembers sitting in frees its position. */
function pruneZones(
  zones: Record<string, number>,
  seats: Record<string, HotelSeat>
): Record<string, number> {
  const inUse = new Set(Object.values(seats).map((seat) => seat.zone))
  return Object.fromEntries(Object.entries(zones).filter(([zone]) => inUse.has(zone)))
}
