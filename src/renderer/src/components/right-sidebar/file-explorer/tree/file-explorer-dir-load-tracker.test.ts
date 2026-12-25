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

  it('keeps an equivalent spelling outstanding until its own read finishes', () => {
    const tracker = createFileExplorerDirLoadTracker()
    const upper = tracker.begin('C:\\R\\B')
    const lower = tracker.begin('C:\\R\\b')

    tracker.finish(upper)
    expect(tracker.findOutstanding('c:\\r\\B')).toBe('C:\\R\\b')
    tracker.finish(lower)
    expect(tracker.findOutstanding('c:\\r\\B')).toBeUndefined()
  })

  it('keeps case-sensitive WSL tails apart while folding the distro name', () => {
    const tracker = createFileExplorerDirLoadTracker()
    tracker.begin('//wsl.localhost/Ubuntu/home/u/Data')

    expect(tracker.findOutstanding('//wsl.localhost/UBUNTU/home/u/Data')).toBe(
      '//wsl.localhost/Ubuntu/home/u/Data'
    )
    expect(tracker.findOutstanding('//wsl.localhost/Ubuntu/home/u/data')).toBeUndefined()
  })
})
