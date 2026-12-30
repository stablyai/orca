// Cells stamp joinedAt by their own clocks: a later join must clear this to outrank across cells.
export const SHADOW_SEAT_OUTRANK_SKEW_MS = 1_000

export function seatOutranks(
  newer: { epoch: number; joinedAt: number },
  seat: { epoch: number; joinedAt: number }
): boolean {
  return newer.epoch > seat.epoch && newer.joinedAt > seat.joinedAt + SHADOW_SEAT_OUTRANK_SKEW_MS
}

export type ShadowSeat = {
  cellId: string
  epoch: number
  generation: number
  // 'active' or 'drain-only'; a newer cell may report other states.
  state: string
  joinedAt: number
  observedAt: number
  // The cell incarnation that reported it: a restart since means the cell forgot it.
  incarnation?: string
}

export type RecentlyLeftSeat = {
  cellId: string
  epoch: number
  generation: number
  incarnation?: string
  closeCode?: number
  // A full resync dropped the seat, so no close code was seen.
  resync?: true
  at: number
}

// A join a booking admitted, for the director that booked it (its after-the-fact row).
export type BookedJoin = {
  cellId: string
  userId: string
  relayHostId: string
  epoch: number
  generation: number
  joinedAt: number
  reservedBy: string
}

// A reserve seat behind a later, newer-epoch join of its host elsewhere that placement supersede missed.
export type OutrankedSeat = {
  cellId: string
  userId: string
  relayHostId: string
  epoch: number
  joinedAt: number
  byCellId: string
}

export function hostKey(userId: string, relayHostId: string): string {
  return `${userId}\u0000${relayHostId}`
}

export function parseHostKey(key: string): { userId: string; relayHostId: string } {
  const separator = key.indexOf('\u0000')
  return { userId: key.slice(0, separator), relayHostId: key.slice(separator + 1) }
}
