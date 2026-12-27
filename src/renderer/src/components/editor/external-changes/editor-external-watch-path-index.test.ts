import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { indexEditorExternalWatchBatchPaths } from './editor-external-watch-path-index'

const root = '/repo'
// One name: precomposed as Git reports it (NFC), and decomposed jamo as APFS stores a Finder-made name (NFD).
const composedName = '노트.md'
const decomposedName = composedName.normalize('NFD')

function openFile(overrides: Partial<OpenFile> & Pick<OpenFile, 'id'>): OpenFile {
  return {
    filePath: `${root}/${composedName}`,
    relativePath: composedName,
    worktreeId: 'wt',
    language: 'markdown',
    isDirty: false,
    mode: 'edit',
    ...overrides
  }
}

function matchingIds(
  files: OpenFile[],
  changedName: string,
  worktreePath = root,
  ignoresLetterCase?: () => boolean
): string[] {
  const absolutePath = `${worktreePath}/${changedName}`
  const index = indexEditorExternalWatchBatchPaths(
    { worktreePath, events: [{ kind: 'update', absolutePath }] },
    files,
    { worktreeId: 'wt', worktreePath, runtimeEnvironmentId: null, ignoresLetterCase }
  )
  return index.changes.flatMap((change) => index.matchingOpenFiles(change).map((file) => file.id))
}

describe('indexEditorExternalWatchBatchPaths', () => {
  it('matches clean composed tabs and diffs, but not dirty ones, to a decomposed watcher path', () => {
    const files = [
      openFile({ id: 'clean' }),
      openFile({ id: 'dirty', isDirty: true }),
      openFile({ id: 'diff', mode: 'diff', diffSource: 'unstaged' }),
      openFile({ id: 'dirty-diff', mode: 'diff', diffSource: 'unstaged', isDirty: true })
    ]
    expect(matchingIds(files, decomposedName)).toEqual(['clean', 'diff'])
  })

  it('matches a clean Git-spelled diff to a disk-spelled path only where the host ignores case', () => {
    const relativePath = 'components/Card.tsx'
    const files = [
      openFile({ id: 'diff', mode: 'diff', diffSource: 'unstaged', relativePath }),
      openFile({ id: 'staged', mode: 'diff', diffSource: 'staged', relativePath }),
      openFile({ id: 'dirty', mode: 'diff', diffSource: 'unstaged', relativePath, isDirty: true })
    ]
    expect(matchingIds(files, 'Components/Card.tsx', root, () => true)).toEqual(['diff', 'staged'])
    expect(matchingIds(files, 'Components/Card.tsx', root, () => false)).toEqual([])
    expect(matchingIds(files, relativePath, root, () => false)).toEqual(['diff', 'staged', 'dirty'])
  })

  it('marks Windows tabs below a deleted folder across case and separator spellings', () => {
    const worktreePath = 'C:\\Repo'
    const index = indexEditorExternalWatchBatchPaths(
      { worktreePath, events: [{ kind: 'delete', absolutePath: 'C:\\Repo\\Dir' }] },
      [
        openFile({ id: 'inside', filePath: 'c:/repo/dir/sub/x.ts', relativePath: 'dir/sub/x.ts' }),
        openFile({ id: 'sibling', filePath: 'C:\\Repo\\Dir2\\x.ts', relativePath: 'Dir2/x.ts' })
      ],
      { worktreeId: 'wt', worktreePath, runtimeEnvironmentId: null }
    )
    expect(index.openEditorsBelowDeletedFolders.map(({ file }) => file.id)).toEqual(['inside'])
  })

  it('marks WSL tabs below a folder deleted under the other UNC host spelling', () => {
    const worktreePath = '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo'
    const index = indexEditorExternalWatchBatchPaths(
      { worktreePath, events: [{ kind: 'delete', absolutePath: `${worktreePath}\\dir` }] },
      [
        openFile({
          id: 'inside',
          filePath: '\\\\wsl$\\Ubuntu\\home\\u\\repo\\dir\\sub\\x.ts',
          relativePath: 'dir/sub/x.ts'
        }),
        openFile({
          id: 'sibling',
          filePath: '\\\\wsl$\\Ubuntu\\home\\u\\repo\\dir2\\x.ts',
          relativePath: 'dir2/x.ts'
        })
      ],
      {
        worktreeId: 'wt',
        worktreePath,
        runtimeEnvironmentId: null,
        allowLocalWindowsWslAliases: true
      }
    )
    expect(index.openEditorsBelowDeletedFolders.map(({ file }) => file.id)).toEqual(['inside'])
  })
})
