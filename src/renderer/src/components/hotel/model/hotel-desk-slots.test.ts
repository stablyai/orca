import { expect, it } from 'vitest'
import { HOTEL_ZONE_COLUMNS, nearestFreeSlot } from './hotel-desk-slots'

// The scan nearestFreeSlot replaced: every desk up to two rows past the largest one in use.
function scan(taken: ReadonlyMap<number, string>, anchors: readonly number[]): number {
  const distance = (a: number, b: number): number =>
    Math.abs((a % HOTEL_ZONE_COLUMNS) - (b % HOTEL_ZONE_COLUMNS)) +
    Math.abs(Math.floor(a / HOTEL_ZONE_COLUMNS) - Math.floor(b / HOTEL_ZONE_COLUMNS)) * 2
  const limit = Math.max(...anchors, ...taken.keys(), 0) + HOTEL_ZONE_COLUMNS * 2
  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (let slot = 0; slot <= limit; slot += 1) {
    const near = Math.min(...anchors.map((anchor) => distance(slot, anchor)))
    if (!taken.has(slot) && near < bestDistance) {
      best = slot
      bestDistance = near
    }
  }
  return best
}

it('finds the same nearest free desk as a scan of every desk, at any slot size', () => {
  let seed = 7
  const random = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed % n
  }
  for (let round = 0; round < 300; round += 1) {
    const taken = new Map<number, string>()
    const size = random(40)
    for (let i = 0; i < size; i += 1) {
      taken.set(random(60), 'x')
    }
    const anchors = [...taken.keys()].filter(() => random(3) === 0)
    if (anchors.length > 0) {
      expect(nearestFreeSlot(taken, anchors)).toBe(scan(taken, anchors))
    }
  }
  expect(nearestFreeSlot(new Map([[1_000_000_000, 'far']]), [1_000_000_000])).toBe(1_000_000_001)
})
