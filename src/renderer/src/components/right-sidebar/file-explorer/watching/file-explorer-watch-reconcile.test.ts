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
    invalidateDirLoads: (roots) => {
      tracker.invalidateSubtree(createSubtreeMatcher(roots))
    }
  })
  return {
    cache: () => cache,
    isCurrent: (path: string) => tracker.isCurrent(tokens[path]),
    expanded: () => useAppStore.getState().expandedDirs.W
  }
}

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

  it('keeps a folder deleted and then recreated in the same batch', () => {
    const snapshot = { '/r': dir('/r', ['d']), '/r/d': dir('/r/d', ['old.ts']) }
    const fresh = { ...snapshot, '/r/d': dir('/r/d', ['new.ts']) }
    useAppStore.setState({ expandedDirs: { W: new Set(['/r/d']) } })

    const result = reconcile(snapshot, fresh, [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true }
    ])

    expect(result.cache()['/r/d']).toBe(fresh['/r/d'])
    expect(result.isCurrent('/r/d')).toBe(true)
    expect([...result.expanded()]).toEqual(['/r/d'])
  })

  it('purges a folder created and then deleted in the same batch', () => {
    const snapshot = { '/r': dir('/r', ['d']), '/r/d': dir('/r/d', ['new.ts']) }
    useAppStore.setState({ expandedDirs: { W: new Set(['/r/d']) } })

    const result = reconcile(snapshot, snapshot, [
      { kind: 'create', absolutePath: '/r/d', isDirectory: true },
      { kind: 'delete', absolutePath: '/r/d' }
    ])

    expect(Object.keys(result.cache())).toEqual(['/r'])
    expect(result.isCurrent('/r/d')).toBe(false)
    expect([...result.expanded()]).toEqual([])
  })
})
