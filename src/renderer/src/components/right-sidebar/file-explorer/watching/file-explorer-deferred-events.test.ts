import { afterEach, describe, expect, it } from 'vitest'
import type { Dispatch, SetStateAction } from 'react'
import { useAppStore } from '@/store'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import { FileWatchEventBuffer } from '../../../../../../shared/file-watch/filesystem-watch-event-buffer'
import type { DirCache } from '../tree/file-explorer-types'
import { deferFileExplorerWatchEvents } from './file-explorer-deferred-events'
import { processFileExplorerFsPayload } from './file-explorer-watch-reconcile'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

const creates = (count: number): FsChangeEvent[] =>
  Array.from({ length: count }, (_, index) => ({
    kind: 'create' as const,
    absolutePath: `/r/new/${index}.ts`
  }))
const deleteOld: FsChangeEvent = { kind: 'delete', absolutePath: '/r/src/old' }
const renameA: FsChangeEvent = {
  kind: 'rename',
  absolutePath: '/r/src/b',
  oldAbsolutePath: '/r/src/a'
}

function dir(path: string, names: string[]): DirCache {
  return {
    children: names.map((name) => ({
      name,
      path: `${path}/${name}`,
      relativePath: `${path}/${name}`.slice(3),
      isDirectory: true,
      isSymlink: false,
      depth: 0
    }))
  }
}

describe('deferFileExplorerWatchEvents', () => {
  it('keeps removals that arrive after the buffer filled with creates', () => {
    const deferred = new FileWatchEventBuffer()
    expect(deferFileExplorerWatchEvents(deferred, false, creates(5_000), false)).toBe(false)
    expect(deferFileExplorerWatchEvents(deferred, false, [deleteOld, renameA], false)).toBe(true)
    expect(deferred.take()).toEqual([deleteOld, renameA])
  })

  it('buffers only removals once a full refresh is owed', () => {
    const deferred = new FileWatchEventBuffer()
    const deleteX: FsChangeEvent = { kind: 'delete', absolutePath: '/r/x' }
    expect(
      deferFileExplorerWatchEvents(
        deferred,
        true,
        [{ kind: 'create', absolutePath: '/r/y' }, deleteX],
        false
      )
    ).toBe(true)
    expect(deferred.take()).toEqual([deleteX])
  })

  it('strips overflow before the capacity test instead of collapsing the buffer', () => {
    const deferred = new FileWatchEventBuffer()
    deferFileExplorerWatchEvents(deferred, false, creates(4_999), false)
    const latched = deferFileExplorerWatchEvents(
      deferred,
      false,
      [
        { kind: 'overflow', absolutePath: '/r' },
        { kind: 'create', absolutePath: '/r/z' }
      ],
      false
    )
    expect(latched).toBe(true)
    expect(deferred.size).toBe(0)
  })

  it('keeps at most 5,000 buffered removals', () => {
    const deferred = new FileWatchEventBuffer()
    const deletes = Array.from({ length: 5_001 }, (_, index) => ({
      kind: 'delete' as const,
      absolutePath: `/r/gone/${index}`
    }))
    deferFileExplorerWatchEvents(deferred, false, deletes.slice(0, 5_000), false)
    expect(deferFileExplorerWatchEvents(deferred, false, deletes.slice(5_000), false)).toBe(true)
    expect(deferred.size).toBe(5_000)
  })

  it('gives the kept removals their structural cleanup at teardown', () => {
    const deferred = new FileWatchEventBuffer()
    deferFileExplorerWatchEvents(deferred, false, creates(5_000), false)
    deferFileExplorerWatchEvents(deferred, false, [deleteOld, renameA], false)
    let cache: Record<string, DirCache> = {
      '/r': dir('/r', ['src']),
      '/r/src': dir('/r/src', ['old', 'a']),
      '/r/src/old': dir('/r/src/old', ['deep']),
      '/r/src/old/deep': dir('/r/src/old/deep', []),
      '/r/src/a': dir('/r/src/a', [])
    }
    const setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>> = (update) => {
      cache = typeof update === 'function' ? update(cache) : update
    }
    useAppStore.setState({
      expandedDirs: { W: new Set(['/r/src', '/r/src/old', '/r/src/a']) }
    })

    processFileExplorerFsPayload({
      payload: { worktreePath: '/r', events: deferred.take() },
      currentWorktreePath: '/r',
      worktreeId: 'W',
      cache,
      expanded: new Set(['/r/src', '/r/src/old', '/r/src/a']),
      setDirCache,
      setSelectedPath: () => {},
      refreshDir: () => {},
      refreshTree: () => {}
    })

    expect(Object.keys(cache).sort()).toEqual(['/r', '/r/src'])
    expect([...useAppStore.getState().expandedDirs.W]).toEqual(['/r/src'])
  })
})
