import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { FsChangeEvent } from '#shared/file-watch/filesystem-change-event'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { fileExplorerEntriesToTreeNodes } from '../tree/file-explorer-directory-listing'
import { processFileExplorerFsPayload } from './file-explorer-watch-reconcile'
import { createBatchStructure } from './file-explorer-watcher-reconcile'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

describe('createBatchStructure', () => {
  it('resolves an ordered batch by platform path rules', () => {
    const batch = createBatchStructure()
    // Windows paths fold case and separators; a WSL distro name folds, its Linux path does not.
    batch.remove('C:\\R\\Win')
    batch.create('c:\\r\\WIN\\x.ts', false)
    batch.remove('//wsl.localhost/Ubuntu/home/u/A')
    batch.create('//wsl.localhost/UBUNTU/home/u/a', true)
    batch.remove('/r/nest')
    batch.create('/r/nest', true)
    batch.remove('/r/nest/child')
    batch.remove('/r/docs')
    batch.create('/r/docs', false)

    expect(batch.resolve()).toEqual({
      removedRoots: new Set(['//wsl.localhost/Ubuntu/home/u/A', '/r/nest/child', '/r/docs']),
      recreatedRoots: new Set(['C:\\R\\Win', '/r/nest'])
    })
    expect(
      [
        'C:\\R\\Win',
        'c:\\r\\win\\other.ts',
        '//wsl.localhost/UBUNTU/home/u/A',
        '//wsl.localhost/Ubuntu/home/u/a',
        '/r/nest',
        '/r/nest/child',
        '/r/docs'
      ].map((path) => batch.fateOf(path))
    ).toEqual(['recreated', 'removed', 'removed', 'untouched', 'recreated', 'removed', 'removed'])
    // The file now at /r/docs exists as an entry, though no folder came back there.
    expect(['/r/docs', '/r/docs/x.ts'].map((path) => batch.entryFateOf(path))).toEqual([
      'recreated',
      'removed'
    ])
    expect(batch.isInsideReplacedFolder('C:\\R\\WIN\\x.ts')).toBe(true)
    expect(batch.isInsideReplacedFolder('//wsl.localhost/Ubuntu/home/u/A/b')).toBe(false)
  })
})

it('reconciles both sides of a directory link across Windows spellings and a pending retarget', () => {
  const root = 'C:/repo'
  const cache: Record<string, DirCache> = {
    [root]: {
      children: fileExplorerEntriesToTreeNodes(
        [
          { name: 'Real', isDirectory: true, isSymlink: false },
          { name: 'Busy', isDirectory: true, isSymlink: false },
          { name: 'OtherLink', isDirectory: true, isSymlink: true },
          { name: 'dist', isDirectory: true, isSymlink: false },
          { name: 'DistLink', isDirectory: true, isSymlink: true, symlinkTargetName: 'dist' },
          { name: 'Link', isDirectory: true, isSymlink: true, symlinkTargetName: 'Real' }
        ],
        root,
        -1,
        root,
        { kind: 'local' }
      )
    }
  }
  const expanded = new Set(['C:/repo/Real', 'C:/repo/Busy', 'C:/repo/Link', 'C:/repo/Link/Sub'])
  for (const path of expanded) {
    cache[path] = { children: [] }
  }
  cache['C:/repo/Real'].children = fileExplorerEntriesToTreeNodes(
    [
      { name: 'Sub', isDirectory: true, isSymlink: false },
      { name: 'File', isDirectory: false, isSymlink: false }
    ],
    'C:/repo/Real',
    0,
    root,
    { kind: 'local' }
  )
  const refresh = (event: FsChangeEvent) => {
    const reads = new Set<string>()
    const deferred = new Set<string>()
    processFileExplorerFsPayload({
      currentWorktreePath: root,
      worktreeId: 'links',
      cache,
      expanded,
      payload: { worktreePath: root, events: [event] },
      setSelectedPath: () => {},
      setDirCache: () => {},
      refreshDir: (path) => reads.add(path),
      refreshTree: () => reads.add('full'),
      markDirsStale: (paths) => paths.forEach((path) => deferred.add(path))
    })
    return { reads, deferred }
  }
  const create = { kind: 'create', absolutePath: 'c:\\REPO\\busy\\x' } as const
  expect(refresh(create).reads).toEqual(new Set(['C:/repo/Busy']))
  expect(
    refresh({ kind: 'update', absolutePath: 'c:/repo/REAL/file', isDirectory: false }).reads
  ).toEqual(new Set())
  expect(
    refresh({ kind: 'update', absolutePath: 'c:/repo/REAL/Sub', isDirectory: false }).reads
  ).toEqual(new Set(['C:/repo/Real', 'C:/repo/Link', 'C:/repo/Link/Sub']))
  expect(
    refresh({
      kind: 'rename',
      absolutePath: create.absolutePath,
      oldAbsolutePath: 'c:/repo/otherlink/x'
    }).reads
  ).toEqual(new Set(['full']))
  cache['C:/repo/Busy/Nested'] = { children: [] }
  // Without a delete event, the folder may be a replacement whose open descendants are out of date.
  expect(refresh({ kind: 'create', absolutePath: 'c:/repo/BUSY' }).reads).toEqual(new Set(['full']))
  expect(refresh(create).reads).toEqual(new Set(['C:/repo/Busy']))
  delete cache['C:/repo/Busy/Nested']
  cache['C:/repo/DistLink'] = { children: [] }
  expanded.add('C:/repo/DistLink')
  // The watch never reports `dist`, so no event would say when this alias is out of date.
  expect(refresh(create).reads).toContain('C:/repo/DistLink')
  delete cache['C:/repo/DistLink']
  expanded.delete('C:/repo/DistLink')
  delete cache['C:/repo/Link/Sub']
  expect(refresh({ kind: 'delete', absolutePath: 'C:/repo/Real/Sub/x' }).reads).toEqual(
    new Set(['full'])
  )
  cache['C:/repo/Link/Sub'] = { children: [] }
  expanded.delete('C:/repo/Link')
  delete cache['C:/repo/Link']
  refresh({ kind: 'update', absolutePath: 'c:/repo/LINK' })
  expanded.add('C:/repo/Link')
  cache['C:/repo/Link'] = { children: [] }
  // Before the parent listing commits, Busy may already be the new target.
  expect(refresh(create).reads).toContain('C:/repo/Link')
  expanded.delete('C:/repo/Link')
  expect(refresh(create).deferred).toEqual(new Set(['C:/repo/Link', 'C:/repo/Link/Sub']))
})
