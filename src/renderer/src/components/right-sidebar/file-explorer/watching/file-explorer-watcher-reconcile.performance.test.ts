// Perf contract for the live Explorer watch (#49637 reland): a full 5,000-event watch batch must
// resolve each path's final state in O(events x path depth), not by rescanning the batch per path.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_BUFFERED_FILE_WATCH_EVENTS } from '../../../../../../shared/file-watch/filesystem-watch-event-buffer'
import { createBatchStructure } from './file-explorer-watcher-reconcile'

afterEach(() => {
  vi.restoreAllMocks()
})

/** Distinct removals, renames, Windows-equivalent recreates and nested replacements. */
function mixedBatch(): { ops: ['remove' | 'create', string][]; queried: string[] } {
  const ops: ['remove' | 'create', string][] = []
  for (let index = 0; index < 1_500; index++) {
    ops.push(['remove', `/r/gone/${index}/file.ts`])
  }
  for (let index = 0; index < 1_000; index++) {
    ops.push(['remove', `/r/from/${index}`], ['create', `/r/to/${index}`])
  }
  for (let index = 0; index < 500; index++) {
    ops.push(['remove', `C:\\R\\Win\\${index}`], ['create', `c:\\r\\WIN\\${index}`])
  }
  for (let index = 0; index < 166; index++) {
    ops.push(
      ['remove', `/r/nest/${index}`],
      ['create', `/r/nest/${index}`],
      ['remove', `/r/nest/${index}/child`]
    )
  }
  return { ops, queried: ops.map(([, path]) => path) }
}

/** Map lookups and prefix tests: the unit of path-comparison work either algorithm performs. */
function countComparisons(run: () => void): number {
  let comparisons = 0
  const { get, set } = Map.prototype
  const { startsWith } = String.prototype
  vi.spyOn(Map.prototype, 'get').mockImplementation(function (this: Map<unknown, unknown>, key) {
    comparisons++
    return get.call(this, key)
  })
  vi.spyOn(Map.prototype, 'set').mockImplementation(function (
    this: Map<unknown, unknown>,
    key,
    value
  ) {
    comparisons++
    return set.call(this, key, value)
  })
  vi.spyOn(String.prototype, 'startsWith').mockImplementation(function (
    this: string,
    search: string,
    position?: number
  ) {
    comparisons++
    return startsWith.call(this, search, position)
  })
  run()
  vi.restoreAllMocks()
  return comparisons
}

describe('watch batch final-state resolution', () => {
  it('stays linear in events for a full batch and keeps its decisions', () => {
    const { ops, queried } = mixedBatch()
    expect(ops.length).toBeLessThanOrEqual(MAX_BUFFERED_FILE_WATCH_EVENTS)
    const batch = createBatchStructure()
    let removedRoots = 0
    let recreatedRoots = 0

    const comparisons = countComparisons(() => {
      for (const [kind, path] of ops) {
        if (kind === 'remove') {
          batch.remove(path)
        } else {
          batch.create(path)
        }
      }
      const resolved = batch.resolve()
      removedRoots = resolved.removedRoots.size
      recreatedRoots = resolved.recreatedRoots.size
      for (const path of queried) {
        batch.fateOf(path)
      }
    })

    // A rescan per path would compare about 12.5 million op pairs here.
    expect(comparisons).toBeLessThanOrEqual(40 * ops.length)
    expect({ removedRoots, recreatedRoots }).toEqual({ removedRoots: 2_666, recreatedRoots: 666 })
    expect(batch.fateOf('/r/nest/3')).toBe('recreated')
    expect(batch.fateOf('/r/nest/3/child')).toBe('removed')
    expect(batch.fateOf('c:\\R\\win\\7')).toBe('recreated')
    expect(batch.fateOf('/r/to/9')).toBe('untouched')
  })
})
