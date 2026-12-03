// Where everything stands in the office, in isometric tile coordinates: the amenity strip along the
// back wall, then one desk area per project, worktree clusters inside it, growing downward.
// Every position is a pure function of a stored index: a project's lane comes from its zone index and
// a desk from its slot, so nobody's desk moves when other projects arrive, leave or grow.
import type { HotelResident } from './hotel-residents'
import type { HotelSeatingState } from '../../../../../shared/hotel/hotel-seating-state'
import { HOTEL_ZONE_COLUMNS } from './hotel-desk-slots'

/** Tiles per desk station (desk plus walking room). */
const STATION_TILES = 2
const ZONE_PADDING = 1
const ZONE_GAP = 2
const AMENITY_DEPTH = 5
/** Back-wall tiles per amenity; fixed so amenity seats never move as the office widens. */
const AMENITY_SHARE = 5
const AMENITY_KINDS: readonly HotelAmenityKind[] = ['lounge', 'tv', 'coffee', 'food']
const ZONE_WIDTH = HOTEL_ZONE_COLUMNS * STATION_TILES + ZONE_PADDING * 2
const MIN_WIDTH = AMENITY_KINDS.length * AMENITY_SHARE + 1

export type HotelAmenityKind = 'lounge' | 'tv' | 'coffee' | 'food'

export type HotelAmenitySpot = { id: string; kind: HotelAmenityKind; tx: number; ty: number }

export type HotelAmenity = {
  kind: HotelAmenityKind
  tx: number
  ty: number
  spots: HotelAmenitySpot[]
}

export type HotelZoneLayout = {
  id: string
  name: string
  tx: number
  ty: number
  /** Size in tiles. */
  width: number
  depth: number
}

export type HotelStation = {
  residentKey: string
  zone: string
  slot: number
  tx: number
  ty: number
}

export type HotelClusterLabel = { worktreeId: string; name: string; tx: number; ty: number }

export type HotelOfficeLayout = {
  width: number
  depth: number
  amenities: HotelAmenity[]
  zones: HotelZoneLayout[]
  stations: Map<string, HotelStation>
  clusters: HotelClusterLabel[]
}

function amenities(): HotelAmenity[] {
  return AMENITY_KINDS.map((kind, index) => {
    const tx = index * AMENITY_SHARE + 1
    const ty = 1
    const spots: HotelAmenitySpot[] = []
    for (let i = 0; i < AMENITY_SHARE - 2; i += 1) {
      spots.push({ id: `${kind}:${i}`, kind, tx: tx + i, ty: ty + 2 + (i % 2) })
    }
    return { kind, tx, ty, spots }
  })
}

/** A project's desk area origin: its own lane, by its stored index alone. */
export function hotelZoneOrigin(index: number): { tx: number; ty: number } {
  return { tx: index * (ZONE_WIDTH + ZONE_GAP) + 1, ty: AMENITY_DEPTH }
}

/** Lay out the office for the residents now present and the seats they hold. */
export function layoutHotelOffice(
  residents: readonly HotelResident[],
  seating: HotelSeatingState,
  zoneNames: ReadonlyMap<string, string>
): HotelOfficeLayout {
  const rowsByZone = new Map<string, number>()
  for (const resident of residents) {
    const seat = seating.seats[resident.key]
    if (seat) {
      const rows = Math.floor(seat.slot / HOTEL_ZONE_COLUMNS) + 1
      rowsByZone.set(seat.zone, Math.max(rowsByZone.get(seat.zone) ?? 1, rows))
    }
  }
  const zones: HotelZoneLayout[] = Object.entries(seating.zones)
    .filter(([zone]) => zoneNames.has(zone))
    .sort((a, b) => a[1] - b[1])
    .map(([zone, index]) => ({
      id: zone,
      name: zoneNames.get(zone) ?? zone,
      ...hotelZoneOrigin(index),
      width: ZONE_WIDTH,
      depth: (rowsByZone.get(zone) ?? 1) * STATION_TILES + ZONE_PADDING * 2 + 1
    }))
  const zoneById = new Map(zones.map((zone) => [zone.id, zone]))
  const stations = new Map<string, HotelStation>()
  const clusterSeen = new Map<string, HotelClusterLabel>()
  for (const resident of residents) {
    const seat = seating.seats[resident.key]
    const zone = seat ? zoneById.get(seat.zone) : undefined
    if (!seat || !zone) {
      continue
    }
    const column = seat.slot % HOTEL_ZONE_COLUMNS
    const row = Math.floor(seat.slot / HOTEL_ZONE_COLUMNS)
    const station: HotelStation = {
      residentKey: resident.key,
      zone: zone.id,
      slot: seat.slot,
      tx: zone.tx + ZONE_PADDING + column * STATION_TILES,
      ty: zone.ty + ZONE_PADDING + 1 + row * STATION_TILES
    }
    stations.set(resident.key, station)
    const clusterId = `${resident.hostId}|${resident.worktreeId}`
    const existing = clusterSeen.get(clusterId)
    if (
      !existing ||
      station.ty < existing.ty ||
      (station.ty === existing.ty && station.tx < existing.tx)
    ) {
      clusterSeen.set(clusterId, {
        worktreeId: resident.worktreeId,
        name: resident.worktreeName,
        tx: station.tx,
        ty: station.ty
      })
    }
  }
  const width = Math.max(MIN_WIDTH, ...zones.map((zone) => zone.tx + zone.width + 1))
  const depth = Math.max(AMENITY_DEPTH + 6, ...zones.map((zone) => zone.ty + zone.depth + 1))
  return {
    width,
    depth,
    amenities: amenities(),
    zones,
    stations,
    clusters: [...clusterSeen.values()]
  }
}

/** Idle residents settle into amenity seats, one per seat; the rest stroll at their own stations
 *  (hotelStrollSpot). */
export function assignAmenitySpots(
  idleKeys: readonly string[],
  amenities: readonly HotelAmenity[]
): Map<string, HotelAmenitySpot> {
  const spots = amenities.flatMap((amenity) => amenity.spots)
  const taken = new Set<string>()
  const assigned = new Map<string, HotelAmenitySpot>()
  for (const key of [...idleKeys].sort()) {
    if (taken.size >= spots.length) {
      break
    }
    // Start from a seat derived from the resident so each tends to return to the same one.
    let index = hashString(key) % spots.length
    while (taken.has(spots[index].id)) {
      index = (index + 1) % spots.length
    }
    taken.add(spots[index].id)
    assigned.set(key, spots[index])
  }
  return assigned
}

/** How long an idle resident without an amenity seat stays at one spot before strolling on. */
export const HOTEL_STROLL_MS = 8000
/** A station's walking room, as tile-centre offsets from its desk tile: beside, beside-front, front. */
const STROLL_OFFSETS: readonly (readonly [number, number])[] = [
  [1.5, 0.5],
  [1.5, 1.5],
  [0.5, 1.5]
]

/**
 * Where an idle resident without an amenity seat stands: in its own station's walking room, which no
 * other station uses, so strollers never overlap anyone. The spot changes every period on a phase of
 * the resident's own (`nextAt`), and holds still (`nextAt` null) when motion is reduced.
 */
export function hotelStrollSpot(
  station: Pick<HotelStation, 'residentKey' | 'tx' | 'ty'>,
  now: number,
  still: boolean
): { tx: number; ty: number; nextAt: number | null } {
  const hash = hashString(station.residentKey)
  const phase = hash % HOTEL_STROLL_MS
  const period = still ? 0 : Math.floor((now + phase) / HOTEL_STROLL_MS)
  const [dx, dy] = STROLL_OFFSETS[(hash + period) % STROLL_OFFSETS.length]
  return {
    tx: station.tx + dx,
    ty: station.ty + dy,
    nextAt: still ? null : (period + 1) * HOTEL_STROLL_MS - phase
  }
}

/** Small stable string hash (FNV-1a); appearance and seat preference derive from it. */
export function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}
