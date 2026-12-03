// Desk positions in a project's desk area: slot n sits in row n / HOTEL_ZONE_COLUMNS, column
// n % HOTEL_ZONE_COLUMNS, and finding a desk costs work that follows the population, never the size
// of a remembered slot.

/** Desks per row in a project's desk area. */
export const HOTEL_ZONE_COLUMNS = 4

function slotDistance(a: number, b: number): number {
  const dx = (a % HOTEL_ZONE_COLUMNS) - (b % HOTEL_ZONE_COLUMNS)
  const dy = Math.floor(a / HOTEL_ZONE_COLUMNS) - Math.floor(b / HOTEL_ZONE_COLUMNS)
  return Math.abs(dx) + Math.abs(dy) * 2
}

function rowOf(slot: number): number {
  return Math.floor(slot / HOTEL_ZONE_COLUMNS)
}

/** The free desk nearest an anchor (ties to the lowest slot). Some desk within `need` rows of any
 *  anchor is free, and a desk more than `need + 1` rows from every anchor is farther than that, so
 *  only rows near the anchors are looked at: the work follows the population, not the slot values. */
export function nearestFreeSlot(
  taken: ReadonlyMap<number, string>,
  anchors: readonly number[]
): number {
  const need = Math.ceil((taken.size + 1) / HOTEL_ZONE_COLUMNS)
  const candidates = new Set<number>()
  for (const anchor of anchors) {
    const row = rowOf(anchor)
    for (let r = Math.max(0, row - need - 1); r <= row + need + 1; r += 1) {
      for (let column = 0; column < HOTEL_ZONE_COLUMNS; column += 1) {
        candidates.add(r * HOTEL_ZONE_COLUMNS + column)
      }
    }
  }
  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (const slot of [...candidates].sort((a, b) => a - b)) {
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
export function firstFreshRowSlot(taken: ReadonlyMap<number, string>): number {
  const occupiedRows = new Set([...taken.keys()].map(rowOf))
  let row = 0
  while (occupiedRows.has(row)) {
    row += 1
  }
  return row * HOTEL_ZONE_COLUMNS
}
