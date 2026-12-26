import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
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

it('keeps a selected file selected after an external rename', () => {
  let selectedPath: string | null = '/repo/old.md'
  const setSelectedPath = (
    update: string | null | ((path: string | null) => string | null)
  ): void => {
    selectedPath = typeof update === 'function' ? update(selectedPath) : update
  }

  processFileExplorerFsPayload({
    payload: {
      worktreePath: '/repo',
      events: [
        {
          kind: 'rename',
          absolutePath: '/repo/new.md',
          oldAbsolutePath: '/repo/old.md',
          isDirectory: false
        }
      ]
    },
    currentWorktreePath: '/repo',
    worktreeId: 'worktree-1',
    cache: {},
    expanded: new Set(),
    setDirCache: (update) => void update,
    setSelectedPath,
    refreshDir: () => {},
    refreshTree: () => {}
  })

  expect(selectedPath).toBe('/repo/new.md')
})
