// Perf contract for the live Explorer watch (#49637 reland): a watch batch of up to 5,000 events
// resolves each path's final state in O(events x path depth), with answers a brute-force reference
// agrees with on every query.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as PathPrefixesModule from './file-explorer-path-prefixes'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { MAX_BUFFERED_FILE_WATCH_EVENTS } from '../../../../../../shared/file-watch/filesystem-watch-event-buffer'

const visits = vi.hoisted(() => {
  const state: { count: number } = { count: 0 }
  return state
})
vi.mock('./file-explorer-path-prefixes', async (importOriginal) => {
  const original = await importOriginal<typeof PathPrefixesModule>()
  return {
    ...original,
    forEachPathPrefix: (key: string | null, visit: (prefix: string) => boolean | void) =>
      original.forEachPathPrefix(key, (prefix) => {
        visits.count++
        return visit(prefix)
      })
  }
})

import { createBatchStructure, type BatchPathFate } from './file-explorer-watcher-reconcile'

type Op = ['remove' | 'create', string]

afterEach(() => {
  vi.restoreAllMocks()
})

/** Distinct removals, renames, Windows-equivalent recreates and ordered nested replacements. */
function scalingBatch(events: number): Op[] {
  const ops: Op[] = []
  for (let unit = 0; ops.length < events; unit++) {
    switch (unit % 4) {
      case 0:
        ops.push(['remove', `/r/gone/${unit}/file.ts`])
        break
      case 1:
        ops.push(['remove', `/r/from/${unit}`], ['create', `/r/to/${unit}`])
        break
      case 2:
        ops.push(['remove', `C:\\R\\Win\\${unit}`], ['create', `c:\\r\\WIN\\${unit}`])
        break
      default:
        ops.push(
          ['remove', `/r/nest/${unit}`],
          ['create', `/r/nest/${unit}`],
          ['remove', `/r/nest/${unit}/child`]
        )
    }
  }
  return ops.slice(0, events)
}

// The resolver keeps all per-path state in maps, so any scan of it steps a map iterator.
const mapIteratorPrototype: { next: () => IteratorResult<unknown> } = Object.getPrototypeOf(
  new Map().entries()
)

/** Candidate visits plus every map lookup, write and iteration step while resolving the batch. */
function measure(ops: Op[]): number {
  const batch = createBatchStructure()
  let mapWork = 0
  const { get, set, has } = Map.prototype
  const { next } = mapIteratorPrototype
  vi.spyOn(Map.prototype, 'get').mockImplementation(function (this: Map<unknown, unknown>, key) {
    mapWork++
    return get.call(this, key)
  })
  vi.spyOn(Map.prototype, 'has').mockImplementation(function (this: Map<unknown, unknown>, key) {
    mapWork++
    return has.call(this, key)
  })
  vi.spyOn(Map.prototype, 'set').mockImplementation(function (
    this: Map<unknown, unknown>,
    key,
    value
  ) {
    mapWork++
    return set.call(this, key, value)
  })
  vi.spyOn(mapIteratorPrototype, 'next').mockImplementation(function (this: unknown) {
    mapWork++
    return next.call(this)
  })
  visits.count = 0
  for (const [kind, path] of ops) {
    if (kind === 'remove') {
      batch.remove(path)
    } else {
      batch.create(path)
    }
  }
  batch.resolve()
  for (const [, path] of ops) {
    batch.fateOf(path)
    batch.isInsideReplacedFolder(path)
  }
  vi.restoreAllMocks()
  return visits.count + mapWork
}

// --- Brute-force reference: rescans the whole batch for every query. ---
const segmentsOf = (key: string): string[] => key.split('/').filter(Boolean)
const isWithin = (key: string, ancestor: string): boolean => {
  const a = segmentsOf(ancestor)
  const k = segmentsOf(key)
  return (
    key.startsWith('/') === ancestor.startsWith('/') &&
    a.length <= k.length &&
    a.every((segment, index) => segment === k[index])
  )
}
function referenceFate(ops: Op[], path: string): BatchPathFate {
  const key = normalizeRuntimePathForComparison(path)
  let removedAt = -1
  let createdAt = -1
  ops.forEach(([kind, opPath], index) => {
    const opKey = normalizeRuntimePathForComparison(opPath)
    if (kind === 'remove' && isWithin(key, opKey)) {
      removedAt = index
    }
    if (kind === 'create' && isWithin(opKey, key)) {
      createdAt = index
    }
  })
  return removedAt === -1 ? 'untouched' : createdAt > removedAt ? 'recreated' : 'removed'
}
/** Every removed path, first spelling per comparison key, split by its fate at the batch end. */
function referenceRoots(ops: Op[]): { removed: Set<string>; recreated: Set<string> } {
  const firstSpelling = new Map<string, string>()
  for (const [kind, opPath] of ops) {
    const key = normalizeRuntimePathForComparison(opPath)
    if (kind === 'remove' && !firstSpelling.has(key)) {
      firstSpelling.set(key, opPath)
    }
  }
  const removed = new Set<string>()
  const recreated = new Set<string>()
  for (const path of firstSpelling.values()) {
    ;(referenceFate(ops, path) === 'removed' ? removed : recreated).add(path)
  }
  return { removed, recreated }
}
function referenceInsideReplaced(ops: Op[], path: string): boolean {
  const key = normalizeRuntimePathForComparison(path)
  return ops.some(
    ([kind, opPath]) =>
      kind === 'remove' &&
      normalizeRuntimePathForComparison(opPath) !== key &&
      isWithin(key, normalizeRuntimePathForComparison(opPath)) &&
      referenceFate(ops, opPath) === 'recreated'
  )
}

/** Deterministic mixed-order batch over a small, deeply overlapping set of paths. */
function richBatch(): { ops: Op[]; paths: string[] } {
  const posix = ['/r/a', '/r/a/b', '/r/a/b/c', '/r/a/d', '/r/e', '/r/e/f', '/r/e/f/g', '/r/h']
  const windows = ['C:\\R\\X', 'c:\\r\\x\\Y', 'C:\\r\\X\\y\\Z', 'c:\\R\\w']
  // The distro name folds case; the Linux path after it does not.
  const wsl = [
    '//wsl.localhost/Ubuntu/home/u/A',
    '//wsl.localhost/UBUNTU/home/u/A/b',
    '//wsl.localhost/Ubuntu/home/u/a'
  ]
  const paths = [...posix, ...windows, ...wsl, 'C:\\R\\x\\Y', 'c:\\r\\X\\Y\\z', '/r/a/b/c/deep']
  let seed = 7
  const next = (bound: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed % bound
  }
  const ops: Op[] = []
  for (let index = 0; index < 600; index++) {
    const path = paths[next(paths.length)]
    if (next(5) === 0) {
      // A rename: source gone, destination (possibly another spelling) created.
      ops.push(['remove', path], ['create', paths[next(paths.length)]])
    } else {
      ops.push([next(2) === 0 ? 'remove' : 'create', path])
    }
  }
  // Queried but never touched by the batch.
  return { ops, paths: [...paths, '/r/untouched', '/r/z/q', '//wsl.localhost/Ubuntu/home/u/B'] }
}

describe('watch batch final-state resolution', () => {
  it('does work linear in the batch at 500, 2,000 and 5,000 events', () => {
    const workPerEvent = [500, 2_000, MAX_BUFFERED_FILE_WATCH_EVENTS].map(
      (events) => measure(scalingBatch(events)) / events
    )
    // A rescan per query grows the per-event work about tenfold from 500 to 5,000 events.
    expect(Math.max(...workPerEvent)).toBeLessThanOrEqual(40)
    expect(workPerEvent[2] / workPerEvent[0]).toBeLessThanOrEqual(1.25)
  })

  it('agrees with a brute-force reference on every path, replaced folder and removed root', () => {
    const { ops, paths } = richBatch()
    const batch = createBatchStructure()
    for (const [kind, path] of ops) {
      if (kind === 'remove') {
        batch.remove(path)
      } else {
        batch.create(path)
      }
    }
    const { removedRoots, recreatedRoots } = batch.resolve()
    const queried = [...new Set([...paths, ...ops.map(([, path]) => path)])]

    expect(queried.map((path) => [path, batch.fateOf(path)])).toEqual(
      queried.map((path) => [path, referenceFate(ops, path)])
    )
    expect(queried.map((path) => [path, batch.isInsideReplacedFolder(path)])).toEqual(
      queried.map((path) => [path, referenceInsideReplaced(ops, path)])
    )
    const expected = referenceRoots(ops)
    expect(removedRoots).toEqual(expected.removed)
    expect(recreatedRoots).toEqual(expected.recreated)
    expect(expected.removed.size).toBeGreaterThan(0)
    expect(expected.recreated.size).toBeGreaterThan(0)
    expect(
      queried.filter((path) => referenceFate(ops, path) === 'untouched').length
    ).toBeGreaterThan(0)
  })
})
