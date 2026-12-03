// Perf contract for PR #55360 (CodeRabbit review comment 4778354255): finding a newcomer's desk
// scanned every slot up to the largest one in use, so one remembered desk far down a lane (the stored
// seating accepts any slot) made each new arrival look at that many desks. The search now looks only
// at rows near the anchors, sized by how many desks are taken.
import { expect, it, vi } from 'vitest'
import { nearestFreeSlot } from './hotel-desk-slots'

it('looks at a few rows of desks beside a far desk, not every desk before it', () => {
  const taken = new Map([[100_000, 'far']])
  const lookups = vi.spyOn(taken, 'has')
  expect(nearestFreeSlot(taken, [100_000])).toBe(100_001)
  // One taken desk: the anchor's row and two rows either side, four desks each. The scan made
  // 100,009 lookups here.
  expect(lookups).toHaveBeenCalledTimes(20)
})
