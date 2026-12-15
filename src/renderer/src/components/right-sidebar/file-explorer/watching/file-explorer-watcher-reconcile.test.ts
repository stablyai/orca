import type React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import {
  applyUnownedFileExplorerCleanup,
  createBatchStructure
} from './file-explorer-watcher-reconcile'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

const removals: FsChangeEvent[] = [
  { kind: 'delete', absolutePath: '/w2/d' },
  { kind: 'rename', absolutePath: '/w2/f', oldAbsolutePath: '/w2/e' }
]

describe('applyUnownedFileExplorerCleanup', () => {
  it('clears the workspace reveal and expansions under removed paths', () => {
    useAppStore.setState({
      pendingExplorerReveal: { worktreeId: 'W2', filePath: '/w2/d/x', requestId: 1 },
      expandedDirs: { W2: new Set(['/w2/d', '/w2/e']) }
    })

    applyUnownedFileExplorerCleanup('W2', '/w2', removals)

    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
    expect([...useAppStore.getState().expandedDirs.W2]).toEqual([])
  })

  it("keeps another workspace's reveal at the same path", () => {
    const reveal = { worktreeId: 'W1', filePath: '/w2/d/x', requestId: 1 }
    useAppStore.setState({ pendingExplorerReveal: reveal })

    applyUnownedFileExplorerCleanup('W2', '/w2', removals)

    expect(useAppStore.getState().pendingExplorerReveal).toEqual(reveal)
  })

  it('clears a reveal and selection inside a replaced folder, keeping what the batch recreated', () => {
    useAppStore.setState({
      pendingExplorerReveal: { worktreeId: 'W2', filePath: '/w2/d/old.ts', requestId: 1 }
    })
    let selected: string | null = '/w2/d/new.ts'
    const setSelectedPath = (next: React.SetStateAction<string | null>): void => {
      selected = typeof next === 'function' ? next(selected) : next
    }
    const replace: FsChangeEvent[] = [
      { kind: 'delete', absolutePath: '/w2/d' },
      { kind: 'create', absolutePath: '/w2/d', isDirectory: true },
      { kind: 'create', absolutePath: '/w2/d/new.ts', isDirectory: false }
    ]

    applyUnownedFileExplorerCleanup('W2', '/w2', replace, setSelectedPath)
    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
    expect(selected).toBe('/w2/d/new.ts')

    selected = '/w2/d/old.ts'
    applyUnownedFileExplorerCleanup('W2', '/w2', replace, setSelectedPath)
    expect(selected).toBeNull()
  })
})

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
