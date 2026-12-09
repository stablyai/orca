import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SearchFileResult } from '../../../../../../shared/file-search/code-search-types'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { replaceInSearchFiles, type SearchReplaceContext } from './search-replace-files'
import { compileSearchReplace } from './search-replace-text'
import type { FileExplorerOperationRoute } from '../navigation/file-explorer-operation-owner'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  notify: vi.fn(),
  quiesce: vi.fn(),
  release: vi.fn(),
  openFiles: new Array<{
    id: string
    filePath: string
    isDirty: boolean
    lastKnownDiskSignature?: string
  }>(),
  editorDrafts: {} as Record<string, string | undefined>
}))

vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readRuntimeFileContent: mocks.read
}))
vi.mock('@/runtime/files/mutations/runtime-file-mutation-client', () => ({
  writeRuntimeFile: mocks.write
}))
vi.mock('@/components/editor/autosave/editor-autosave', () => ({
  notifyEditorExternalFileChange: mocks.notify,
  requestEditorSaveQuiesce: mocks.quiesce,
  getOpenFilesForExternalFileChange: (
    openFiles: typeof mocks.openFiles,
    target: { worktreePath: string; relativePath: string }
  ) => openFiles.filter((file) => file.filePath === `${target.worktreePath}/${target.relativePath}`)
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ openFiles: mocks.openFiles, editorDrafts: mocks.editorDrafts })
  }
}))

const route: FileExplorerOperationRoute = {
  target: { kind: 'local' },
  expectedExecutionHostId: 'local'
}

function context(): SearchReplaceContext {
  return {
    worktreeId: 'wt',
    worktreePath: '/repo',
    runtimeEnvironmentId: null,
    guard: { route, assertCurrent: () => route },
    compiled: compileSearchReplace(
      { query: 'old', caseSensitive: true, wholeWord: false, useRegex: false },
      'new',
      false
    )
  }
}

function file(relativePath: string, columns: number[] = [1], text?: string): SearchFileResult {
  const lineContent = text ?? (columns.length > 1 ? 'old old' : 'old')
  const matchLength = text?.length ?? 3
  const matches = columns.map((column) => ({
    line: 1,
    column,
    matchLength,
    lineContent
  }))
  return { filePath: `/repo/${relativePath}`, relativePath, matches }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.openFiles = []
  mocks.editorDrafts = {}
  mocks.quiesce.mockResolvedValue(mocks.release)
  mocks.write.mockResolvedValue({ ok: true })
})

describe('replaceInSearchFiles', () => {
  it('writes replaced content, notifies open editors, and skips files with unsaved tabs', async () => {
    mocks.openFiles = [{ id: 'dirty', filePath: '/repo/dirty.ts', isDirty: true }]
    mocks.read.mockImplementation(async ({ relativePath }: { relativePath: string }) => ({
      content: relativePath === 'b.ts' ? 'old old' : 'old',
      isBinary: false
    }))

    const summary = await replaceInSearchFiles(context(), [
      { fileResult: file('a.ts') },
      { fileResult: file('b.ts', [1, 5]) },
      { fileResult: file('dirty.ts') }
    ])

    expect(summary).toEqual({
      replacedCount: 3,
      replacedFiles: 2,
      dirtyFiles: ['dirty.ts'],
      staleFiles: [],
      notUtf8Files: [],
      unverifiableFiles: [],
      failures: []
    })
    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt', worktreePath: '/repo' }),
      '/repo/b.ts',
      'new new',
      undefined,
      expect.objectContaining({ requireLosslessUtf8: true })
    )
    expect(mocks.write).not.toHaveBeenCalledWith(
      expect.anything(),
      '/repo/dirty.ts',
      expect.anything()
    )
    expect(mocks.notify).toHaveBeenCalledTimes(2)
    // The dirty file never takes the autosave hold; the two replacements release theirs.
    expect(mocks.release).toHaveBeenCalledTimes(2)
  })

  it('replaces only the targeted match and reports binary or changed files as stale', async () => {
    mocks.read
      .mockResolvedValueOnce({ content: 'old old', isBinary: false })
      .mockResolvedValueOnce({ content: '', isBinary: true })
      .mockResolvedValueOnce({ content: 'edited since', isBinary: false })

    const summary = await replaceInSearchFiles(context(), [
      { fileResult: file('a.ts', [1, 5]), targets: [{ line: 1, column: 5, matchLength: 3 }] },
      { fileResult: file('image.png') },
      { fileResult: file('c.ts') }
    ])

    expect(summary.replacedCount).toBe(1)
    expect(summary.staleFiles).toEqual(['image.png', 'c.ts'])
    expect(mocks.write).toHaveBeenCalledTimes(1)
    expect(mocks.write).toHaveBeenCalledWith(
      expect.anything(),
      '/repo/a.ts',
      'old new',
      undefined,
      expect.objectContaining({ requireLosslessUtf8: true })
    )
  })

  it('refuses to rewrite a file that did not decode as UTF-8', async () => {
    mocks.read.mockResolvedValue({ content: 'old caf\uFFFD', isBinary: false })

    const summary = await replaceInSearchFiles(context(), [{ fileResult: file('latin1.txt') }])

    expect(summary.notUtf8Files).toEqual(['latin1.txt'])
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('stops before writing when the tab became dirty during the read', async () => {
    mocks.read.mockImplementation(async () => {
      mocks.openFiles.push({ id: 'a', filePath: '/repo/a.ts', isDirty: true })
      return { content: 'old', isBinary: false }
    })

    const summary = await replaceInSearchFiles(context(), [{ fileResult: file('a.ts') }])

    expect(summary.dirtyFiles).toEqual(['a.ts'])
    expect(summary.replacedFiles).toBe(0)
    expect(mocks.write).not.toHaveBeenCalled()
    expect(mocks.release).toHaveBeenCalledTimes(1)
  })

  it('stops for a retained draft that differs from its disk baseline', async () => {
    mocks.openFiles = [
      {
        id: 'a',
        filePath: '/repo/a.ts',
        isDirty: false,
        lastKnownDiskSignature: getDiskBaselineSignature('old')
      }
    ]
    mocks.read.mockImplementation(async () => {
      mocks.editorDrafts.a = 'old  '
      return { content: 'old', isBinary: false }
    })

    const summary = await replaceInSearchFiles(context(), [{ fileResult: file('a.ts') }])

    expect(summary.dirtyFiles).toEqual(['a.ts'])
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('still replaces while a retained draft matches its disk baseline', async () => {
    mocks.openFiles = [
      {
        id: 'a',
        filePath: '/repo/a.ts',
        isDirty: false,
        lastKnownDiskSignature: getDiskBaselineSignature('old')
      }
    ]
    mocks.editorDrafts.a = 'old'
    mocks.read.mockResolvedValue({ content: 'old', isBinary: false })

    const summary = await replaceInSearchFiles(context(), [{ fileResult: file('a.ts') }])

    expect(summary.replacedFiles).toBe(1)
    expect(mocks.write).toHaveBeenCalledTimes(1)
  })

  it('skips the file when any reported match is missing', async () => {
    mocks.read.mockResolvedValue({ content: 'old XX', isBinary: false })

    const summary = await replaceInSearchFiles(context(), [{ fileResult: file('a.ts', [1, 5]) }])

    expect(summary.staleFiles).toEqual(['a.ts'])
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('skips the file when the searched text changed at the same position', async () => {
    const changed = context()
    changed.compiled = compileSearchReplace(
      { query: '\\d\\-', caseSensitive: true, wholeWord: false, useRegex: true },
      '$&X',
      false
    )
    mocks.read.mockResolvedValue({ content: '6-', isBinary: false })

    const summary = await replaceInSearchFiles(changed, [{ fileResult: file('a.ts', [1], '5-') }])

    expect(summary.staleFiles).toEqual(['a.ts'])
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('skips the file when capture selection changes the replacement', async () => {
    const changed = context()
    changed.compiled = compileSearchReplace(
      { query: '(foo$)|(foo)', caseSensitive: true, wholeWord: false, useRegex: true },
      '$1',
      false
    )
    mocks.read.mockResolvedValue({ content: 'foo!', isBinary: false })

    const summary = await replaceInSearchFiles(changed, [{ fileResult: file('a.ts', [1], 'foo') }])

    expect(summary.staleFiles).toEqual(['a.ts'])
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('reports clipped matches as unverifiable rather than stale', async () => {
    const clipped: SearchFileResult = {
      filePath: '/repo/a.ts',
      relativePath: 'a.ts',
      matches: [
        {
          line: 1,
          column: 1,
          matchLength: 501,
          lineContent: 'a'.repeat(500),
          displayColumn: 1,
          displayMatchLength: 500
        }
      ]
    }
    mocks.read.mockResolvedValue({ content: 'a'.repeat(501), isBinary: false })

    const summary = await replaceInSearchFiles(context(), [{ fileResult: clipped }])

    expect(summary.unverifiableFiles).toEqual(['a.ts'])
    expect(summary.staleFiles).toEqual([])
    expect(mocks.write).not.toHaveBeenCalled()
  })

  it('reports a write refused by the disk precondition as stale', async () => {
    mocks.read.mockResolvedValue({ content: 'old', isBinary: false })
    mocks.write.mockResolvedValue({ ok: false, diskConflict: 'changed' })

    const summary = await replaceInSearchFiles(context(), [{ fileResult: file('a.ts') }])

    expect(summary.staleFiles).toEqual(['a.ts'])
    expect(summary.replacedFiles).toBe(0)
    expect(mocks.notify).not.toHaveBeenCalled()
    expect(mocks.release).toHaveBeenCalledTimes(1)
  })

  it('reports a failed write without writing other files twice', async () => {
    mocks.read.mockResolvedValue({ content: 'old', isBinary: false })
    mocks.write.mockRejectedValueOnce(new Error('permission denied'))

    const summary = await replaceInSearchFiles(context(), [
      { fileResult: file('a.ts') },
      { fileResult: file('b.ts') }
    ])

    expect(summary.failures).toEqual([{ relativePath: 'a.ts', message: 'permission denied' }])
    expect(summary.replacedFiles).toBe(1)
    expect(mocks.write).toHaveBeenCalledTimes(2)
  })
})
