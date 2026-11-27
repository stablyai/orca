import { describe, expect, it } from 'vitest'
import { createSubtreeMatcher } from '../watching/file-explorer-watcher-reconcile'
import { createFileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'

describe('invalidateSubtree', () => {
  it('supersedes reads at and under the roots, across path styles, and only those', () => {
    const tracker = createFileExplorerDirLoadTracker()
    const src = tracker.begin('/r/src')
    const nested = tracker.begin('/r/src/a')
    const sibling = tracker.begin('/r/srcx')
    const windows = tracker.begin('C:\\R\\Src\\b')

    const invalidated = tracker.invalidateSubtree(
      createSubtreeMatcher(new Set(['/r/src', 'c:/r/src']))
    )

    expect(invalidated.sort()).toEqual(['/r/src', '/r/src/a', 'C:\\R\\Src\\b'])
    expect(tracker.isCurrent(src)).toBe(false)
    expect(tracker.isCurrent(nested)).toBe(false)
    expect(tracker.isCurrent(windows)).toBe(false)
    expect(tracker.isCurrent(sibling)).toBe(true)
    expect(tracker.isCurrent(tracker.begin('/r/src'))).toBe(true)
  })
})
