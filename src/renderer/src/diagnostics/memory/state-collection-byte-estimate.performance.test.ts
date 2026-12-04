// Fleet-scale diagnostics fixes (#51986, #52153): estimateStateCollectionKB previously created an empty WeakSet per slice,
// so any slice holding a back-reference to the root store (#51986) or referencing sibling top-level slices (#52153)
// walked the entire store and falsely reported ~35-66 MB while saturating NODE_BUDGET_PER_SLICE.
import { describe, expect, it } from 'vitest'
import { markCensusBorrowedValues } from './census-borrowed-values'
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

    expect(report.heavySlice).toBeGreaterThanOrEqual(175)
    expect(report.projectedSlice ?? 0).toBeLessThan(10)
  })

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

    expect(report.heavySlice).toBeGreaterThanOrEqual(175)
    expect(report.projectedSlice ?? 0).toBeLessThan(10)
    expect(report.sharedA).toBeGreaterThanOrEqual(90)
    expect(report.sharedB).toBeGreaterThanOrEqual(90)
  })
})

// A fleet census reported a 375 MB store, 150 MB of it a "duplicated" worktree catalog that measured
// about 4 MB: sizes were a mean over the first 16 keys times the key count, so one repo holding most
// worktrees swung its slice 80x with key order, and an index over tab rows reported them again.
describe('estimateStateCollectionKB lopsided and borrowed collections contract', () => {
  const row = (repo: string, index: number) => ({
    id: `${repo}::/workspaces/${repo}/task-${index}`,
    branch: `refs/heads/task-${index}`,
    head: 'a'.repeat(40)
  })
  // 4,000 rows of about 190 bytes each, plus 60 repos of 3 rows.
  const catalog = (bigRepoFirst: boolean) => {
    const small = Array.from({ length: 60 }, (_, repo): [string, unknown[]] => [
      `small-${repo}`,
      Array.from({ length: 3 }, (_, index) => row(`small-${repo}`, index))
    ])
    const big: [string, unknown[]] = [
      'big',
      Array.from({ length: 4000 }, (_, index) => row('big', index))
    ]
    return Object.fromEntries(bigRepoFirst ? [big, ...small] : [...small, big])
  }

  it('sizes a catalog dominated by one repo the same wherever that repo sits', () => {
    const first = estimateStateCollectionKB({ worktreesByRepo: catalog(true) }, 4).worktreesByRepo
    const last = estimateStateCollectionKB({ worktreesByRepo: catalog(false) }, 4).worktreesByRepo

    expect(Math.abs(first - last)).toBeLessThan(first * 0.05)
    expect(first).toBeGreaterThan(500)
    expect(first).toBeLessThan(1200)
  })

  it('walks into the values of a Map', () => {
    const bySession = new Map(
      Array.from({ length: 50 }, (_, index) => [
        `session-${index}`,
        { transcript: ['x'.repeat(20_000)] }
      ])
    )

    expect(estimateStateCollectionKB({ bySession }, 4).bySession).toBeGreaterThan(900)
  })

  it('leaves rows a slice only indexes to the slice that owns them', () => {
    const tabs = Array.from({ length: 2000 }, (_, index) => ({
      id: `tab-${index}`,
      title: 'x'.repeat(200)
    }))
    const report = estimateStateCollectionKB(
      {
        tabsByWorktree: { worktree: tabs },
        tabIndex: {
          byId: markCensusBorrowedValues(new Map(tabs.map((tab) => [tab.id, tab])))
        }
      },
      4
    )

    expect(report.tabsByWorktree).toBeGreaterThan(400)
    expect(report.tabIndex).toBeLessThan(120)
  })
})
