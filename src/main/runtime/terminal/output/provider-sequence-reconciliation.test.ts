import { describe, expect, it } from 'vitest'
import {
  endpointLossAfterAttachCapture,
  recordEndpointLoss
} from './provider-sequence-reconciliation'

function losses(...entries: [sequence: number, epoch: number][]) {
  let pending: ReturnType<typeof recordEndpointLoss> | undefined
  for (const [sequence, epoch] of entries) {
    pending = recordEndpointLoss(pending, sequence, epoch)
  }
  return pending
}

describe('endpointLossAfterAttachCapture', () => {
  it('keeps only a loss that follows both the attach start and an earlier pending loss', () => {
    const big = Number.MAX_SAFE_INTEGER - 10
    // Pending before the attach, newer loss inside it: the newer one dropped the new stream.
    expect(endpointLossAfterAttachCapture(losses([15, 1], [25, 2]), 1)).toEqual({
      firstSequence: 25,
      firstEpoch: 2,
      latestSequence: 25,
      latestEpoch: 2
    })
    // Two drops inside the window: the later one postdates the snapshot.
    expect(endpointLossAfterAttachCapture(losses([25, 4], [35, 7]), 3)?.firstSequence).toBe(35)
    expect(endpointLossAfterAttachCapture(losses([big, big], [big + 5, big + 1]), big - 1)).toEqual(
      { firstSequence: big + 5, firstEpoch: big + 1, latestSequence: big + 5, latestEpoch: big + 1 }
    )
    // A single loss inside the window may precede the snapshot, so the attach consumes it.
    expect(endpointLossAfterAttachCapture(losses([25, 4]), 3)).toBeUndefined()
    // Losses that all precede the attach are covered by its snapshot.
    expect(endpointLossAfterAttachCapture(losses([15, 1], [15, 2]), 2)).toBeUndefined()
    // Callers without an attach start keep the consume-on-attach behavior.
    expect(endpointLossAfterAttachCapture(losses([15, 1], [25, 2]), undefined)).toBeUndefined()
    expect(endpointLossAfterAttachCapture(undefined, 0)).toBeUndefined()
  })
})
