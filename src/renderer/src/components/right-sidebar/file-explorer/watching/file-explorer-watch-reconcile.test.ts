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
  events: FsChangeEvent[],
  selectedPath: string | null = null
) {
  let cache = latest
  const setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>> = (update) => {
    cache = typeof update === 'function' ? update(cache) : update
  }
  const tracker = createFileExplorerDirLoadTracker()
  const refreshed: string[] = []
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
    setSelectedPath: (update) => {
      selectedPath = typeof update === 'function' ? update(selectedPath) : update
    },
    refreshDir: (dirPath) => refreshed.push(dirPath),
    refreshTree: () => {},
    invalidateDirLoads: (roots) => tracker.invalidateSubtree(createSubtreeMatcher(roots))
  })
  return {
    cache: () => cache,
    selectedPath: () => selectedPath,
    isCurrent: (path: string) => tracker.isCurrent(tokens[path]),
    expanded: () => useAppStore.getState().expandedDirs.W,
    refreshed: () => refreshed
  }
}

describe('a folder created without a delete event', () => {
  it.each([true, undefined])(
    'rereads it so a cached read error cannot stick to the row (isDirectory: %s)',
    (isDirectory) => {
      const cache = {
        '/r': dir('/r', ['d']),
        '/r/d': { children: [], error: "ENOENT: no such file or directory, scandir '/r/d'" }
      }
      useAppStore.setState({ expandedDirs: { W: new Set(['/r/d']) } })

      const result = reconcile(cache, cache, [
        { kind: 'create', absolutePath: '/r/d', isDirectory }
      ])

      expect(result.refreshed().toSorted()).toEqual(['/r', '/r/d'])
    }
  )

  it('rereads only the parent when a file now holds the path', () => {
    const cache = { '/r': dir('/r', ['d']), '/r/d': dir('/r/d', ['a.ts']) }
    useAppStore.setState({ expandedDirs: { W: new Set(['/r/d']) } })

    const result = reconcile(cache, cache, [
      { kind: 'create', absolutePath: '/r/d', isDirectory: false }
    ])

    expect(result.refreshed()).toEqual(['/r'])
  })

  it('does not reread a folder the batch also deletes', () => {
    const cache = { '/r': dir('/r', ['d']), '/r/d': dir('/r/d', ['old.ts']) }
    useAppStore.setState({ expandedDirs: { W: new Set(['/r/d']) } })

    const result = reconcile(cache, cache, [
      { kind: 'delete', absolutePath: '/r/d' },
      { kind: 'create', absolutePath: '/r/d', isDirectory: true }
    ])

    expect(result.refreshed().filter((path) => path === '/r/d')).toHaveLength(1)
  })
})

describe('owned watch batch targets', () => {
  it.each<FsChangeEvent>([
    { kind: 'delete', absolutePath: '/r/src' },
    { kind: 'rename', oldAbsolutePath: '/r/src', absolutePath: '/r/moved', isDirectory: true }
  ])('keeps only recreated reveal and selection targets after a $kind', (remove) => {
    const cache = { '/r': dir('/r', ['src']), '/r/src': dir('/r/src', ['new.ts', 'old.ts']) }
    const events: FsChangeEvent[] = [
      remove,
      { kind: 'create', absolutePath: '/r/src/new.ts', isDirectory: false }
    ]

    useAppStore.getState().revealInExplorer('W', '/r/src/new.ts')
    expect(reconcile(cache, cache, events, '/r/src/new.ts').selectedPath()).toBe('/r/src/new.ts')
    expect(useAppStore.getState().pendingExplorerReveal?.filePath).toBe('/r/src/new.ts')

    useAppStore.getState().revealInExplorer('W', '/r/src/old.ts')
    expect(reconcile(cache, cache, events, '/r/src/old.ts').selectedPath()).toBeNull()
    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
  })
})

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

  it('invalidates retained mtimeMs and metadataRequested on file update when refreshOnFileUpdate is disabled', () => {
    const cache: Record<string, DirCache> = {
      '/r': {
        metadataRequested: true,
        children: [
          {
            name: 'a.ts',
            path: '/r/a.ts',
            relativePath: 'a.ts',
            isDirectory: false,
            isSymlink: false,
            mtimeMs: 10,
            depth: 0
          },
          {
            name: 'b.ts',
            path: '/r/b.ts',
            relativePath: 'b.ts',
            isDirectory: false,
            isSymlink: false,
            mtimeMs: 20,
            depth: 0
          }
        ]
      }
    }
    const result = reconcile(cache, cache, [
      { kind: 'update', absolutePath: '/r/a.ts', isDirectory: false }
    ])
    expect(result.refreshed()).toEqual([])
    expect(result.cache()['/r'].metadataRequested).toBeUndefined()
    expect(result.cache()['/r'].children[0].mtimeMs).toBeUndefined()
    expect(result.cache()['/r'].children[1].mtimeMs).toBe(20)
  })
})
