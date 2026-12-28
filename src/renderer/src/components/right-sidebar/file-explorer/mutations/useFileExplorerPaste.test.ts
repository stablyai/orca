// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileWriteRefusedError } from '#shared/file-write/file-write-disk-precondition'
import type { ImportItemResult } from '#shared/file-import/filesystem-import-result'
import type { ClipboardPasteContent } from '#shared/clipboard/clipboard-paste-content'
import { resolvePasteDestination, useFileExplorerPaste } from './useFileExplorerPaste'
import type {
  RunFileExplorerExternalImportArgs,
  runFileExplorerExternalImport
} from './file-explorer-import-executor'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  getFileExplorerHistoryMark,
  undoFileExplorer
} from '@/lib/files/explorer/fileExplorerUndoRedo'

const runImportMock =
  vi.fn<(args: RunFileExplorerExternalImportArgs) => Promise<ImportItemResult[]>>()
vi.mock('./file-explorer-import-executor', () => ({
  runFileExplorerExternalImport: (...args: Parameters<typeof runFileExplorerExternalImport>) =>
    runImportMock(...args)
}))

vi.mock(import('@/lib/files/explorer/fileExplorerUndoRedo'), async (importOriginal) => {
  const history = await importOriginal()
  return { ...history, commitFileExplorerOp: vi.fn(history.commitFileExplorerOp) }
})
const commitOpMock = vi.mocked(commitFileExplorerOp)

const deleteRuntimePathMock = vi.fn()
vi.mock('@/runtime/files/mutations/runtime-file-mutation-client', () => ({
  deleteRuntimePath: (...args: unknown[]) => deleteRuntimePathMock(...args)
}))

const statRuntimePathMock = vi.fn()
const isMissingRuntimePathErrorMock = vi.fn()
vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: (...args: unknown[]) => statRuntimePathMock(...args),
  isMissingRuntimePathError: (...args: unknown[]) => isMissingRuntimePathErrorMock(...args)
}))

const readRuntimeDirectoryMock = vi.fn()
vi.mock('@/runtime/files/reads/runtime-directory-read', () => ({
  readRuntimeDirectory: (...args: unknown[]) => readRuntimeDirectoryMock(...args)
}))

const deleteWithPermanentFallbackMock = vi.fn()
vi.mock('./file-explorer-trash-fallback', () => ({
  deleteWithPermanentFallback: (...args: unknown[]) => deleteWithPermanentFallbackMock(...args)
}))

const captureGuardMock = vi.fn()
vi.mock('@/lib/files/explorer/file-explorer-operation-owner', () => ({
  captureFileExplorerOperationGuard: (...args: unknown[]) => captureGuardMock(...args)
}))

const isWebMock = vi.fn()
vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: () => isWebMock()
}))

vi.mock('@/lib/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => vi.fn()
}))

const toastErrorMock = vi.fn()
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => toastErrorMock(...args) }
}))

const readClipboardContentMock = vi.fn<() => Promise<ClipboardPasteContent>>()
const saveImageAsTempFileMock = vi.fn<() => Promise<string | null>>()

/** Narrowed so the plain props object stays assignable to FileExplorerOperationOwner. */
const LOCAL_OPERATION_OWNER = { kind: 'local' } as const

const GUARD_ROUTE = {
  target: { kind: 'local' },
  connectionId: undefined,
  expectedExecutionHostId: 'local'
} as const

const guardMock = {
  route: GUARD_ROUTE,
  assertCurrent: vi.fn(() => GUARD_ROUTE)
}

function importedResult(
  sourcePath: string,
  destPath: string,
  kind: 'file' | 'directory' = 'file'
): ImportItemResult {
  return { sourcePath, status: 'imported', destPath, kind, renamed: false }
}

/** A clipboard snapshot with no files, no text and no picture; tests override only what they exercise. */
function clipboardSnapshot(overrides: Partial<ClipboardPasteContent> = {}): ClipboardPasteContent {
  return { text: '', filePaths: [], linkHtml: '', hasImage: false, ...overrides }
}

function renderPasteHook(overrides: Partial<Parameters<typeof useFileExplorerPaste>[0]> = {}) {
  const props = {
    worktreeId: 'wt-1',
    worktreePath: '/repo',
    displayRootPath: '/repo',
    selectedNode: null,
    refreshDir: vi.fn(),
    setSelectedPath: vi.fn(),
    operationOwner: LOCAL_OPERATION_OWNER,
    ...overrides
  }
  return renderHook(() => useFileExplorerPaste(props))
}

beforeEach(() => {
  vi.clearAllMocks()
  isWebMock.mockReturnValue(false)
  readClipboardContentMock.mockResolvedValue(clipboardSnapshot())
  saveImageAsTempFileMock.mockResolvedValue(null)
  vi.stubGlobal('api', {
    ...window.api,
    ui: {
      ...window.api?.ui,
      readClipboardPasteContent: readClipboardContentMock,
      saveClipboardImageAsTempFile: saveImageAsTempFileMock
    }
  })
  captureGuardMock.mockReturnValue(guardMock)
  runImportMock.mockResolvedValue([])
  deleteRuntimePathMock.mockResolvedValue(undefined)
  // 每次撤销前都会重新核对目标状态；默认与注册时一致，未改动的用例保持原行为。
  statRuntimePathMock.mockResolvedValue({ size: 10, isDirectory: false, mtime: 0 })
  isMissingRuntimePathErrorMock.mockImplementation(
    (error: unknown) => error instanceof Error && error.message.includes('ENOENT')
  )
  readRuntimeDirectoryMock.mockResolvedValue([])
  deleteWithPermanentFallbackMock.mockImplementation(
    async ({
      deletePath
    }: {
      deletePath: (options?: { permanent?: boolean }) => Promise<void>
    }) => {
      await deletePath()
      return { permanent: false }
    }
  )
})

afterEach(() => {
  clearFileExplorerUndoHistory()
  cleanup()
  vi.unstubAllGlobals()
})

describe('resolvePasteDestination', () => {
  it('returns the selected directory itself', () => {
    const node = {
      name: 'src',
      path: '/repo/src',
      relativePath: 'src',
      isDirectory: true,
      depth: 1
    }
    expect(resolvePasteDestination(node, '/repo')).toBe('/repo/src')
  })

  it('returns the parent directory for a selected file', () => {
    const node = {
      name: 'a.ts',
      path: '/repo/src/a.ts',
      relativePath: 'src/a.ts',
      isDirectory: false,
      depth: 2
    }
    expect(resolvePasteDestination(node, '/repo')).toBe('/repo/src')
  })

  it('returns the display root when nothing is selected', () => {
    expect(resolvePasteDestination(null, '/repo')).toBe('/repo')
  })

  it('returns null when the display root is missing', () => {
    expect(resolvePasteDestination(null, null)).toBeNull()
    const node = {
      name: 'src',
      path: '/repo/src',
      relativePath: 'src',
      isDirectory: true,
      depth: 1
    }
    expect(resolvePasteDestination(node, null)).toBeNull()
  })

  it('does not crash when the selected file path has no parent segment', () => {
    const node = {
      name: 'a.ts',
      path: 'a.ts',
      relativePath: 'a.ts',
      isDirectory: false,
      depth: 1
    }
    expect(typeof resolvePasteDestination(node, '/repo')).toBe('string')
  })
})

describe('useFileExplorerPaste pasteInto', () => {
  it('imports clipboard file paths through the shared executor and registers undo', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ filePaths: ['/os/a.png', '/os/b.txt'] })
    )
    runImportMock.mockResolvedValue([importedResult('/os/a.png', '/repo/a.png')])
    const refreshDir = vi.fn()
    const setSelectedPath = vi.fn()
    const { result } = renderHook(() =>
      useFileExplorerPaste({
        worktreeId: 'wt-1',
        worktreePath: '/repo',
        displayRootPath: '/repo',
        selectedNode: null,
        refreshDir,
        setSelectedPath,
        operationOwner: LOCAL_OPERATION_OWNER
      })
    )

    await result.current.pasteInto('/repo')

    expect(readClipboardContentMock).toHaveBeenCalled()
    expect(saveImageAsTempFileMock).not.toHaveBeenCalled()
    expect(runImportMock).toHaveBeenCalledTimes(1)
    const args = runImportMock.mock.calls[0][0]
    expect(args.worktreeId).toBe('wt-1')
    expect(args.worktreePath).toBe('/repo')
    expect(args.destinationDir).toBe('/repo')
    expect(args.guard).toBe(guardMock)
    expect(args.sourcePaths).toEqual(['/os/a.png', '/os/b.txt'])
    expect(args.refreshDir).toBe(refreshDir)
    expect(args.setSelectedPath).toBe(setSelectedPath)
    expect(commitOpMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to the clipboard bitmap as a temp file when no file paths exist', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ hasImage: true }))
    saveImageAsTempFileMock.mockResolvedValue('/tmp/orca-clipboard.png')
    runImportMock.mockResolvedValue([
      importedResult('/tmp/orca-clipboard.png', '/repo/orca-clipboard.png')
    ])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    expect(saveImageAsTempFileMock).toHaveBeenCalledTimes(1)
    expect(runImportMock).toHaveBeenCalledTimes(1)
    expect(runImportMock.mock.calls[0][0].sourcePaths).toEqual(['/tmp/orca-clipboard.png'])
  })

  it('is a silent no-op when the clipboard has neither file paths nor an image', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot())
    saveImageAsTempFileMock.mockResolvedValue(null)
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    expect(runImportMock).not.toHaveBeenCalled()
    expect(saveImageAsTempFileMock).not.toHaveBeenCalled()
    expect(commitOpMock).not.toHaveBeenCalled()
    expect(toastErrorMock).not.toHaveBeenCalled()
  })

  it('does not import the bitmap when the clipboard also holds text', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ text: 'copied words', hasImage: null })
    )
    saveImageAsTempFileMock.mockResolvedValue('/tmp/should-not-import.png')
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    expect(saveImageAsTempFileMock).not.toHaveBeenCalled()
    expect(runImportMock).not.toHaveBeenCalled()
  })

  it('still tries the bitmap fallback when the image probe fails', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ hasImage: null, imageProbeError: 'probe unavailable' })
    )
    saveImageAsTempFileMock.mockResolvedValue('/tmp/orca-clipboard.png')
    runImportMock.mockResolvedValue([
      importedResult('/tmp/orca-clipboard.png', '/repo/orca-clipboard.png')
    ])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    expect(saveImageAsTempFileMock).toHaveBeenCalledTimes(1)
    expect(runImportMock).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the display root is missing', async () => {
    const { result } = renderHook(() =>
      useFileExplorerPaste({
        worktreeId: 'wt-1',
        worktreePath: '/repo',
        displayRootPath: null,
        selectedNode: null,
        refreshDir: vi.fn(),
        setSelectedPath: vi.fn(),
        operationOwner: LOCAL_OPERATION_OWNER
      })
    )

    await result.current.pasteInto('/repo')

    expect(readClipboardContentMock).not.toHaveBeenCalled()
    expect(runImportMock).not.toHaveBeenCalled()
  })

  it('does nothing when the destination is outside the display root', async () => {
    const { result } = renderPasteHook({ displayRootPath: '/repo' })

    await result.current.pasteInto('/elsewhere')

    expect(runImportMock).not.toHaveBeenCalled()
  })

  it('reports an import failure toast when the guard capture fails', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    captureGuardMock.mockImplementation(() => {
      throw new Error('owner unresolved')
    })
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    expect(runImportMock).not.toHaveBeenCalled()
    expect(toastErrorMock).toHaveBeenCalledTimes(1)
  })

  it('never reads the clipboard or imports on the web client', async () => {
    isWebMock.mockReturnValue(true)
    const { result } = renderPasteHook()

    expect(result.current.canPasteUI).toBe(false)
    await result.current.pasteInto('/repo')

    expect(readClipboardContentMock).not.toHaveBeenCalled()
    expect(saveImageAsTempFileMock).not.toHaveBeenCalled()
    expect(runImportMock).not.toHaveBeenCalled()
  })

  it('exposes canPasteUI true on desktop', () => {
    const { result } = renderPasteHook()
    expect(result.current.canPasteUI).toBe(true)
  })
})

describe('useFileExplorerPaste pasteFromClipboard', () => {
  it('resolves the destination from the current selection', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    runImportMock.mockResolvedValue([])
    const dirNode = {
      name: 'src',
      path: '/repo/src',
      relativePath: 'src',
      isDirectory: true,
      depth: 1
    }
    const { result } = renderHook(() =>
      useFileExplorerPaste({
        worktreeId: 'wt-1',
        worktreePath: '/repo',
        displayRootPath: '/repo',
        selectedNode: dirNode,
        refreshDir: vi.fn(),
        setSelectedPath: vi.fn(),
        operationOwner: LOCAL_OPERATION_OWNER
      })
    )

    result.current.pasteFromClipboard()

    await waitFor(() => {
      expect(runImportMock).toHaveBeenCalledTimes(1)
    })
    expect(runImportMock.mock.calls[0][0].destinationDir).toBe('/repo/src')
  })

  it('is a no-op when the display root is missing', () => {
    const { result } = renderHook(() =>
      useFileExplorerPaste({
        worktreeId: 'wt-1',
        worktreePath: '/repo',
        displayRootPath: null,
        selectedNode: null,
        refreshDir: vi.fn(),
        setSelectedPath: vi.fn(),
        operationOwner: LOCAL_OPERATION_OWNER
      })
    )

    result.current.pasteFromClipboard()

    expect(readClipboardContentMock).not.toHaveBeenCalled()
    expect(runImportMock).not.toHaveBeenCalled()
  })
})

describe('useFileExplorerPaste undo/redo op', () => {
  it('does not undo an older operation while a clipboard paste is in flight', async () => {
    let olderUndone = false
    commitFileExplorerOp(getFileExplorerHistoryMark(), {
      undo: async () => {
        olderUndone = true
      },
      redo: async () => {}
    })
    const clipboard = Promise.withResolvers<ClipboardPasteContent>()
    readClipboardContentMock.mockReturnValueOnce(clipboard.promise)
    runImportMock.mockResolvedValue([importedResult('/os/new.txt', '/repo/new.txt')])
    const { result } = renderPasteHook()
    const paste = result.current.pasteInto('/repo')
    const undo = undoFileExplorer()
    clipboard.resolve(clipboardSnapshot({ filePaths: ['/os/new.txt'] }))
    await paste
    expect(await undo).toBe(true)
    expect(olderUndone).toBe(false)
    expect(deleteRuntimePathMock.mock.calls[0][1]).toBe('/repo/new.txt')
  })

  it('deletes every imported destPath on undo and refreshes the destination', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ filePaths: ['/os/a.png', '/os/dir'] })
    )
    runImportMock.mockResolvedValue([
      importedResult('/os/a.png', '/repo/a.png', 'file'),
      importedResult('/os/dir', '/repo/dir', 'directory')
    ])
    const refreshDir = vi.fn()
    const { result } = renderHook(() =>
      useFileExplorerPaste({
        worktreeId: 'wt-1',
        worktreePath: '/repo',
        displayRootPath: '/repo',
        selectedNode: null,
        refreshDir,
        setSelectedPath: vi.fn(),
        operationOwner: LOCAL_OPERATION_OWNER
      })
    )

    await result.current.pasteInto('/repo')

    expect(commitOpMock).toHaveBeenCalledTimes(1)
    const op = commitOpMock.mock.calls[0][1]

    await act(async () => {
      await op.undo()
    })

    expect(deleteWithPermanentFallbackMock).toHaveBeenCalledTimes(2)
    expect(deleteRuntimePathMock).toHaveBeenCalledTimes(2)
    const firstContext = deleteRuntimePathMock.mock.calls[0]
    expect(firstContext[1]).toBe('/repo/a.png')
    expect(firstContext[2]).toBe(false)
    const secondContext = deleteRuntimePathMock.mock.calls[1]
    expect(secondContext[1]).toBe('/repo/dir')
    expect(secondContext[2]).toBe(true)
    expect(refreshDir).toHaveBeenCalledWith('/repo')
  })

  it('does not register an undo op when nothing was imported', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    runImportMock.mockResolvedValue([])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    expect(commitOpMock).not.toHaveBeenCalled()
  })

  it('re-runs the import on redo and tracks the freshly imported paths for the next undo', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    runImportMock.mockResolvedValueOnce([importedResult('/os/a.png', '/repo/a.png')])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    const op = commitOpMock.mock.calls[0][1]

    await act(async () => {
      await op.undo()
    })
    expect(deleteRuntimePathMock).toHaveBeenCalledTimes(1)
    expect(deleteRuntimePathMock.mock.calls[0][1]).toBe('/repo/a.png')

    // Redo re-runs deconflict, so a rename must replace the deletable set.
    runImportMock.mockResolvedValueOnce([importedResult('/os/a.png', '/repo/a-1.png')])
    await act(async () => {
      await op.redo()
    })
    expect(runImportMock).toHaveBeenCalledTimes(2)

    deleteRuntimePathMock.mockClear()
    await act(async () => {
      await op.undo()
    })
    expect(deleteRuntimePathMock).toHaveBeenCalledTimes(1)
    expect(deleteRuntimePathMock.mock.calls[0][1]).toBe('/repo/a-1.png')
  })

  it('redo stays a silent no-op when the sources no longer exist', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ filePaths: ['/tmp/orca-clipboard.png'] })
    )
    runImportMock.mockResolvedValueOnce([
      importedResult('/tmp/orca-clipboard.png', '/repo/orca-clipboard.png')
    ])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    const op = commitOpMock.mock.calls[0][1]

    // The temp image was cleaned up by the OS, so the re-import yields nothing.
    runImportMock.mockResolvedValueOnce([])
    await act(async () => {
      await op.redo()
    })

    deleteRuntimePathMock.mockClear()
    await act(async () => {
      await op.undo()
    })
    expect(deleteRuntimePathMock).not.toHaveBeenCalled()
  })

  it('propagates a refused undo deletion so the explorer undo stack keeps the op', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    runImportMock.mockResolvedValueOnce([importedResult('/os/a.png', '/repo/a.png')])
    deleteWithPermanentFallbackMock.mockRejectedValue(new FileWriteRefusedError())
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')

    const op = commitOpMock.mock.calls[0][1]

    await expect(op.undo()).rejects.toBeInstanceOf(FileWriteRefusedError)
  })

  it('keeps a cancelled permanent-delete item on disk and never replays it', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ filePaths: ['/os/a.png', '/os/b.png'] })
    )
    runImportMock.mockResolvedValueOnce([
      importedResult('/os/a.png', '/repo/a.png'),
      importedResult('/os/b.png', '/repo/b.png')
    ])
    // Trash deletion of a.png fails and the user refuses the permanent fallback.
    deleteWithPermanentFallbackMock.mockImplementation(async ({ name }: { name: string }) =>
      name === 'a.png' ? null : { permanent: false }
    )
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')
    const op = commitOpMock.mock.calls[0][1]

    await act(async () => {
      await op.undo()
    })

    runImportMock.mockResolvedValueOnce([importedResult('/os/b.png', '/repo/b-1.png')])
    await act(async () => {
      await op.redo()
    })

    expect(runImportMock.mock.calls[1][0].sourcePaths).toEqual(['/os/b.png'])

    // The next undo tracks only the replayed set, so the kept item never re-enters history.
    await act(async () => {
      await op.undo()
    })
    expect(deleteWithPermanentFallbackMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'b-1.png' })
    )
  })

  it('redoes only the sources that the original import actually imported', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ filePaths: ['/os/a.png', '/os/b.png'] })
    )
    runImportMock.mockResolvedValueOnce([
      importedResult('/os/a.png', '/repo/a.png'),
      { sourcePath: '/os/b.png', status: 'failed', reason: 'copy failed' }
    ])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')
    const op = commitOpMock.mock.calls[0][1]

    await act(async () => {
      await op.undo()
    })

    runImportMock.mockResolvedValueOnce([importedResult('/os/a.png', '/repo/a-1.png')])
    await act(async () => {
      await op.redo()
    })

    expect(runImportMock.mock.calls[1][0].sourcePaths).toEqual(['/os/a.png'])
  })
})

describe('useFileExplorerPaste undo destination guard', () => {
  it('refuses undo when an imported file changed after the paste', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    runImportMock.mockResolvedValueOnce([importedResult('/os/a.png', '/repo/a.png')])
    statRuntimePathMock.mockResolvedValueOnce({ size: 10, isDirectory: false, mtime: 0 })
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')
    const op = commitOpMock.mock.calls[0][1]

    // 粘贴后其它进程又写入了内容：文件体积变化，撤销必须拒绝，不能连同新内容一起删掉。
    statRuntimePathMock.mockResolvedValueOnce({ size: 12, isDirectory: false, mtime: 1 })
    await expect(op.undo()).rejects.toThrow('changed after it was pasted')
    expect(deleteWithPermanentFallbackMock).not.toHaveBeenCalled()
  })

  it('refuses undo when a pasted directory gained an entry', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/dir'] }))
    runImportMock.mockResolvedValueOnce([importedResult('/os/dir', '/repo/dir', 'directory')])
    readRuntimeDirectoryMock.mockResolvedValueOnce([])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')
    const op = commitOpMock.mock.calls[0][1]

    readRuntimeDirectoryMock.mockResolvedValueOnce([
      { name: 'new.txt', isDirectory: false, isSymlink: false }
    ])
    statRuntimePathMock.mockResolvedValueOnce({ size: 3, isDirectory: false, mtime: 2 })
    await expect(op.undo()).rejects.toThrow('changed after it was pasted')
    expect(deleteWithPermanentFallbackMock).not.toHaveBeenCalled()
  })

  it('deletes still-unchanged items and refreshes when nothing changed', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    runImportMock.mockResolvedValueOnce([importedResult('/os/a.png', '/repo/a.png')])
    const refreshDir = vi.fn()
    const { result } = renderPasteHook({ refreshDir })

    await result.current.pasteInto('/repo')
    const op = commitOpMock.mock.calls[0][1]

    await op.undo()

    expect(deleteWithPermanentFallbackMock).toHaveBeenCalledTimes(1)
    expect(refreshDir).toHaveBeenCalledWith('/repo')
  })

  it('keeps a destination that already disappeared out of the delete and replay sets', async () => {
    readClipboardContentMock.mockResolvedValue(
      clipboardSnapshot({ filePaths: ['/os/a.png', '/os/b.png'] })
    )
    runImportMock.mockResolvedValueOnce([
      importedResult('/os/a.png', '/repo/a.png'),
      importedResult('/os/b.png', '/repo/b.png')
    ])
    const { result } = renderPasteHook()

    await result.current.pasteInto('/repo')
    const op = commitOpMock.mock.calls[0][1]

    // a.png 已在磁盘上消失：无需删除；b.png 未变仍可删除。
    statRuntimePathMock.mockImplementation(async (_context: unknown, path: string) => {
      if (path === '/repo/a.png') {
        throw new Error('ENOENT: no such file or directory')
      }
      return { size: 10, isDirectory: false, mtime: 0 }
    })
    await op.undo()

    expect(deleteWithPermanentFallbackMock).toHaveBeenCalledTimes(1)
    expect(deleteWithPermanentFallbackMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'b.png' })
    )

    // 重放集合只包含撤销真正删除过的来源。
    runImportMock.mockResolvedValueOnce([importedResult('/os/b.png', '/repo/b.png')])
    await op.redo()
    expect(runImportMock.mock.calls[1][0].sourcePaths).toEqual(['/os/b.png'])
  })
})

describe('useFileExplorerPaste stale registration', () => {
  it('does not register undo when the worktree switched away during the import', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    let resolveImport: (results: ImportItemResult[]) => void = () => {}
    runImportMock.mockImplementation(
      () =>
        new Promise<ImportItemResult[]>((resolve) => {
          resolveImport = resolve
        })
    )
    const { result, rerender } = renderHook(
      ({ worktreeId }: { worktreeId: string }) =>
        useFileExplorerPaste({
          worktreeId,
          worktreePath: '/repo',
          displayRootPath: '/repo',
          selectedNode: null,
          refreshDir: vi.fn(),
          setSelectedPath: vi.fn(),
          operationOwner: LOCAL_OPERATION_OWNER
        }),
      { initialProps: { worktreeId: 'wt-1' } }
    )

    let pasteDone = Promise.resolve()
    act(() => {
      pasteDone = result.current.pasteInto('/repo')
    })
    // Flush the clipboard read so the deferred import is actually pending before the switch.
    await act(async () => {})
    rerender({ worktreeId: 'wt-2' })
    await act(async () => {
      resolveImport([importedResult('/os/a.png', '/repo/a.png')])
      await pasteDone
    })

    expect(commitOpMock).not.toHaveBeenCalled()
  })

  it('does not register undo when the displayed root switched within the same worktree', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    let resolveImport: (results: ImportItemResult[]) => void = () => {}
    runImportMock.mockImplementation(
      () =>
        new Promise<ImportItemResult[]>((resolve) => {
          resolveImport = resolve
        })
    )
    const { result, rerender } = renderHook(
      ({ displayRootPath }: { displayRootPath: string }) =>
        useFileExplorerPaste({
          worktreeId: 'wt-1',
          worktreePath: '/repo',
          displayRootPath,
          selectedNode: null,
          refreshDir: vi.fn(),
          setSelectedPath: vi.fn(),
          operationOwner: LOCAL_OPERATION_OWNER
        }),
      { initialProps: { displayRootPath: '/repo' } }
    )

    let pasteDone = Promise.resolve()
    act(() => {
      pasteDone = result.current.pasteInto('/repo')
    })
    // Flush the clipboard read so the deferred import is actually pending before the switch.
    await act(async () => {})
    rerender({ displayRootPath: '/repo/src' })
    await act(async () => {
      resolveImport([importedResult('/os/a.png', '/repo/a.png')])
      await pasteDone
    })

    expect(commitOpMock).not.toHaveBeenCalled()
  })

  it('still registers undo when the shown scope never changed', async () => {
    readClipboardContentMock.mockResolvedValue(clipboardSnapshot({ filePaths: ['/os/a.png'] }))
    let resolveImport: (results: ImportItemResult[]) => void = () => {}
    runImportMock.mockImplementation(
      () =>
        new Promise<ImportItemResult[]>((resolve) => {
          resolveImport = resolve
        })
    )
    const { result, rerender } = renderHook(
      ({ worktreeId }: { worktreeId: string }) =>
        useFileExplorerPaste({
          worktreeId,
          worktreePath: '/repo',
          displayRootPath: '/repo',
          selectedNode: null,
          refreshDir: vi.fn(),
          setSelectedPath: vi.fn(),
          operationOwner: LOCAL_OPERATION_OWNER
        }),
      { initialProps: { worktreeId: 'wt-1' } }
    )

    let pasteDone = Promise.resolve()
    act(() => {
      pasteDone = result.current.pasteInto('/repo')
    })
    // Flush the clipboard read so the deferred import is actually pending before the re-render.
    await act(async () => {})
    rerender({ worktreeId: 'wt-1' })
    await act(async () => {
      resolveImport([importedResult('/os/a.png', '/repo/a.png')])
      await pasteDone
    })

    expect(commitOpMock).toHaveBeenCalledTimes(1)
  })
})
