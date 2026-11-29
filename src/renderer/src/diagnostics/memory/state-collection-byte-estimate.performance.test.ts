// Fleet-scale diagnostics fix (#51986): estimateStateCollectionKB previously created an empty WeakSet per slice,
// so any slice holding a back-reference to the root store (e.g. AgentStatusProjectionState.inputs)
// walked the entire store and falsely reported ~35 MB while saturating NODE_BUDGET_PER_SLICE.
import { describe, expect, it } from 'vitest'
import { estimateStateCollectionKB } from './state-collection-byte-estimate'

describe('estimateStateCollectionKB root back-reference contract', () => {
  it('does not attribute sibling slices to a slice holding a reference to root state', () => {
    const heavyPayload = 'x'.repeat(20_000)
    const projectionData: { inputs: unknown } = { inputs: null }
    const state: Record<string, unknown> = {
      heavySlice: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i}`, heavyPayload])),
      projectedSlice: {
        rows: new Map([['pane-1', { state: 'working' }]]),
        projection: { data: projectionData }
      }
    }
    projectionData.inputs = state

    const report = estimateStateCollectionKB(state, 10)

    expect(report.heavySlice).toBeGreaterThanOrEqual(350)
    expect(report.projectedSlice ?? 0).toBeLessThan(10)
  })

  // #52153: cross-slice references are skipped without dropping a shared root from either slice.
  it('does not double-count sibling top-level slices referenced from another slice while keeping shared roots counted', () => {
    const heavyPayload = 'x'.repeat(20_000)
    const heavySlice = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`k${i}`, heavyPayload])
    )
    const sharedSlice = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`s${i}`, heavyPayload])
    )
    const state: Record<string, unknown> = {
      heavySlice,
      projectedSlice: {
        rows: new Map([['pane-1', { state: 'working' }]]),
        cachedInputs: { heavySlice }
      },
      sharedA: sharedSlice,
      sharedB: sharedSlice
    }

    const report = estimateStateCollectionKB(state, 10)

    expect(report.heavySlice).toBeGreaterThanOrEqual(350)
    expect(report.projectedSlice ?? 0).toBeLessThan(10)
    expect(report.sharedA).toBeGreaterThanOrEqual(175)
    expect(report.sharedB).toBeGreaterThanOrEqual(175)
  })
})
