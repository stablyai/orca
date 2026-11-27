import { afterEach, describe, expect, it } from 'vitest'
import type { Dispatch, SetStateAction } from 'react'
import { useAppStore } from '@/store'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { DirCache } from '../tree/file-explorer-types'
import { createFileExplorerDirLoadTracker } from '../tree/file-explorer-dir-load-tracker'
import { processFileExplorerFsPayload } from './file-explorer-watch-reconcile'
import { createSubtreeMatcher } from './file-explorer-watcher-reconcile'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

function dir(path: string, names: string[]): DirCache {
  return {
    children: names.map((name) => ({
      name,
      path: `${path}/${name}`,
      relativePath: `${path}/${name}`.slice(3),
      isDirectory: !name.includes('.'),
      isSymlink: false,
      depth: 0
    }))
  }
}

/** Mirrors React's queue: updaters apply in order to the latest state, not the render snapshot. */
function reconcile(
  snapshot: Record<string, DirCache>,
  latest: Record<string, DirCache>,
  events: FsChangeEvent[]
) {
  let cache = latest
  const setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>> = (update) => {
    cache = typeof update === 'function' ? update(cache) : update
  }
  const tracker = createFileExplorerDirLoadTracker()
  const tokens = Object.fromEntries(
    Object.keys(latest).map((path) => [path, tracker.begin(path)] as const)
  )
  processFileExplorerFsPayload({
    payload: { worktreePath: '/r', events },
    currentWorktreePath: '/r',
    worktreeId: 'W',
    cache: snapshot,
    expanded: new Set(useAppStore.getState().expandedDirs.W),
    setDirCache,
    setSelectedPath: () => {},
    refreshDir: () => {},
    refreshTree: () => {},
    invalidateDirLoads: (roots) => tracker.invalidateSubtree(createSubtreeMatcher(roots))
  })
  return {
    cache: () => cache,
    isCurrent: (path: string) => tracker.isCurrent(tokens[path]),
    expanded: () => useAppStore.getState().expandedDirs.W
  }
}

// Batch order (delete then recreate, and the reverse) is covered through the real watch hook and
// tree, where the replacement listing arrives via refreshDir: useFileExplorerWatch.test.ts.
describe('structural purge roots', () => {
  it('purges a first read the render snapshot has not committed yet', () => {
    const snapshot = { '/r': dir('/r', ['src']), '/r/src': dir('/r/src', ['new']) }
    const latest = { ...snapshot, '/r/src/new': { children: [] } }
    useAppStore.setState({ expandedDirs: { W: new Set(['/r/src', '/r/src/new']) } })

    const result = reconcile(snapshot, latest, [{ kind: 'delete', absolutePath: '/r/src/new' }])

    expect(result.isCurrent('/r/src/new')).toBe(false)
    expect(Object.keys(result.cache()).sort()).toEqual(['/r', '/r/src'])
    expect([...result.expanded()]).toEqual(['/r/src'])
  })

  it('leaves the cache and expansion untouched when a file is deleted', () => {
    const snapshot = { '/r': dir('/r', ['src', 'f.ts']), '/r/src': dir('/r/src', []) }
    const expanded = new Set(['/r/src'])
    useAppStore.setState({ expandedDirs: { W: expanded } })

    const result = reconcile(snapshot, snapshot, [{ kind: 'delete', absolutePath: '/r/f.ts' }])

    expect(result.cache()).toBe(snapshot)
    expect(result.expanded()).toBe(expanded)
  })
})
