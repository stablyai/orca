// @vitest-environment happy-dom
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync
} from 'node:fs'
import { join } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { ORCA_EDITOR_SAVE_FILE_EVENT } from '@/lib/editor/autosave/editor-autosave'
import type { EditorSaveFileDetail } from '@/lib/editor/autosave/editor-autosave'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  getFileExplorerHistoryMark,
  redoFileExplorer,
  undoFileExplorer
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import { useFileDeletion } from './useFileDeletion'
import { tryHandleUndoAfterFileOperation } from '../selection/file-explorer-undo-shortcut'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/lib/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => true
}))

let mainLayout: TabsDrawnFromMain | null = null

afterEach(() => {
  mainLayout?.close()
  mainLayout = null
  clearFileExplorerUndoHistory()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

function fileNode(name: string, isSymlink = false): TreeNode {
  return {
    name,
    path: `/repo/${name}`,
    relativePath: name,
    isDirectory: false,
    isSymlink,
    depth: 0,
    operationOwner: { kind: 'local' }
  }
}

function renderDeletionOnDisk(
  disk: Map<string, Buffer>,
  links: ReadonlySet<string> = new Set()
): {
  closeFile: ReturnType<typeof vi.fn>
  deleteFile: (name: string, isSymlink?: boolean) => Promise<void>
  deleteSearchRow: (name: string, path?: string) => Promise<void>
  deleteBatch: (names: string[]) => Promise<void>
  deleteNodes: (nodes: TreeNode[]) => Promise<Set<string>>
  startDelete: (name: string, isSymlink?: boolean) => void
  waitForDeleteEnd: () => Promise<void>
  holdNextRefresh: () => { started: Promise<void>; release: () => void }
} {
  vi.stubGlobal('api', {
    ui: {
      onAppMenuPaste: () => () => {},
      onWindowShortcutConsumed: () => () => {}
    },
    fs: {
      // Reads follow links, but a folder's listing marks them. `C:` names the drive's current
      // folder, not its root `C:\`, so it lists none of the root's files.
      readDir: async ({ dirPath }: { dirPath: string }) => {
        const prefix = /[\\/]$/.test(dirPath) ? dirPath : `${dirPath}/`
        return [...disk.keys()]
          .filter((path) => path.startsWith(prefix))
          .map((path) => ({
            name: path.slice(prefix.length),
            isDirectory: false,
            isSymlink: links.has(path)
          }))
      },
      readFile: async ({ filePath }: { filePath: string }) => {
        const bytes = disk.get(filePath)
        if (!bytes) {
          throw new Error(`ENOENT: no such file or directory, open '${filePath}'`)
        }
        return { content: bytes.toString('utf-8'), isBinary: false }
      },
      writeFile: async ({ filePath, content }: { filePath: string; content: string }) => {
        disk.set(filePath, Buffer.from(content))
        return { ok: true }
      },
      deletePath: async ({ targetPath }: { targetPath: string }) => {
        disk.delete(targetPath)
      }
    }
  })
  const closeFile = vi.fn()
  const setSelectedPaths = vi.fn<(paths: Set<string>) => void>()
  let heldRefresh: { started: () => void; released: Promise<void> } | null = null
  const holdNextRefresh = (): { started: Promise<void>; release: () => void } => {
    const started = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    heldRefresh = { started: started.resolve, released: released.promise }
    return { started: started.promise, release: released.resolve }
  }
  const refreshDir = async (): Promise<void> => {
    const hold = heldRefresh
    heldRefresh = null
    if (hold) {
      hold.started()
      await hold.released
    }
  }
  const { result } = renderHook(() =>
    useFileDeletion({
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      closeFile,
      refreshDir,
      setSelectedPaths,
      isWindows: false
    })
  )
  const startDelete = (name: string, isSymlink = false): void => {
    setSelectedPaths.mockClear()
    result.current.requestDelete(fileNode(name, isSymlink))
  }
  const waitForDeleteEnd = (): Promise<void> =>
    vi.waitFor(() => expect(setSelectedPaths).toHaveBeenLastCalledWith(new Set()))
  const deleteFile = async (name: string, isSymlink = false): Promise<void> => {
    await act(async () => {
      startDelete(name, isSymlink)
      await waitForDeleteEnd()
    })
  }
  const deleteSearchRow = async (name: string, path = `/repo/${name}`): Promise<void> => {
    await act(async () => {
      setSelectedPaths.mockClear()
      // FileExplorerSearchPane's toTreeNode builds a row from a listed path, with no link flag.
      result.current.requestDelete({ ...fileNode(name), path, isSymlink: undefined })
      await waitForDeleteEnd()
    })
  }
  const deleteBatch = async (names: string[]): Promise<void> => {
    await act(async () => {
      setSelectedPaths.mockClear()
      result.current.requestDeleteAll(names.map((name) => fileNode(name)))
      await waitForDeleteEnd()
    })
  }
  const deleteNodes = async (nodes: TreeNode[]): Promise<Set<string>> => {
    await act(async () => {
      setSelectedPaths.mockClear()
      result.current.requestDeleteAll(nodes)
      await vi.waitFor(() => expect(setSelectedPaths).toHaveBeenCalled())
    })
    return setSelectedPaths.mock.calls.at(-1)![0]
  }
  return {
    closeFile,
    deleteNodes,
    deleteFile,
    deleteSearchRow,
    deleteBatch,
    startDelete,
    waitForDeleteEnd,
    holdNextRefresh
  }
}

it('undoes a delete only when the file text can be written back as the same entry', async () => {
  const disk = new Map([
    ['/repo/latin1.txt', Buffer.from('café\n', 'latin1')],
    ['/repo/utf8.txt', Buffer.from('café\n')],
    // A link reads as its target's text.
    ['/repo/link.md', Buffer.from('# rules\n')]
  ])
  const { deleteFile } = renderDeletionOnDisk(disk)

  await deleteFile('latin1.txt')
  await undoFileExplorer()
  expect(disk.has('/repo/latin1.txt')).toBe(false)

  await deleteFile('utf8.txt')
  await undoFileExplorer()
  expect(disk.get('/repo/utf8.txt')?.toString('hex')).toBe('636166c3a90a')

  await deleteFile('link.md', true)
  await undoFileExplorer()
  expect(disk.has('/repo/link.md')).toBe(false)
})

it('undoes a delete from a search row only when its folder lists no link', async () => {
  const disk = new Map([
    ['/repo/notes.md', Buffer.from('notes\n')],
    // A link reads as its target's text.
    ['/repo/link.md', Buffer.from('# rules\n')]
  ])
  const { deleteSearchRow } = renderDeletionOnDisk(disk, new Set(['/repo/link.md']))

  await deleteSearchRow('link.md')
  await undoFileExplorer()
  expect(disk.has('/repo/link.md')).toBe(false)

  await deleteSearchRow('notes.md')
  await undoFileExplorer()
  expect(disk.get('/repo/notes.md')?.toString()).toBe('notes\n')
})

it('redoes a delete only while the file and its open tab hold the text Undo restored', async () => {
  const disk = new Map([['/repo/notes.md', Buffer.from('first\n')]])
  const { closeFile, deleteFile } = renderDeletionOnDisk(disk)
  await deleteFile('notes.md')
  await undoFileExplorer()

  mainLayout = await drawTabsFromMain(useAppStore)
  const store = useAppStore.getState()
  store.openFile({
    filePath: '/repo/notes.md',
    relativePath: 'notes.md',
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    language: 'markdown',
    mode: 'edit'
  })
  await mainLayout.settle()
  const tabId = useAppStore.getState().openFiles[0].id
  await expect(redoFileExplorer()).resolves.toBe(true)
  expect(disk.has('/repo/notes.md')).toBe(false)
  expect(closeFile).toHaveBeenCalledWith(tabId)

  await undoFileExplorer()
  disk.set('/repo/notes.md', Buffer.from('first\nsaved after undo\n'))
  await expect(redoFileExplorer()).rejects.toThrow()
  expect(disk.get('/repo/notes.md')?.toString()).toBe('first\nsaved after undo\n')

  await deleteFile('notes.md')
  await undoFileExplorer()
  closeFile.mockClear()
  store.setEditorDraft(tabId, 'first\ntyped after undo\n')
  store.markFileDirty(tabId, true)
  const saveTab = (event: Event): void => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const detail: EditorSaveFileDetail = event.detail
    detail.claim()
    disk.set('/repo/notes.md', Buffer.from(useAppStore.getState().editorDrafts[detail.fileId]))
    detail.resolve()
  }
  window.addEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, saveTab)
  try {
    await expect(redoFileExplorer()).rejects.toThrow()
  } finally {
    window.removeEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, saveTab)
  }
  expect(disk.get('/repo/notes.md')?.toString()).toBe('first\ntyped after undo\n')
  expect(closeFile).not.toHaveBeenCalled()
})

it('keeps edits to a later batch target in the delete undo snapshot', async () => {
  const disk = new Map([
    ['/repo/first.md', Buffer.from('first\n')],
    ['/repo/second.md', Buffer.from('second\n')]
  ])
  mainLayout = await drawTabsFromMain(useAppStore)
  const store = useAppStore.getState()
  store.openFile({
    filePath: '/repo/second.md',
    relativePath: 'second.md',
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    language: 'markdown',
    mode: 'edit'
  })
  await mainLayout.settle()
  const tabId = useAppStore.getState().openFiles[0].id
  const { deleteBatch } = renderDeletionOnDisk(disk)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.spyOn(window.api.fs, 'deletePath').mockImplementationOnce(async ({ targetPath }) => {
    started.resolve()
    await release.promise
    disk.delete(targetPath)
  })
  const saveTab = (event: Event): void => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const detail: EditorSaveFileDetail = event.detail
    detail.claim()
    disk.set('/repo/second.md', Buffer.from(useAppStore.getState().editorDrafts[detail.fileId]))
    detail.resolve()
  }

  window.addEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, saveTab)
  const deletion = deleteBatch(['first.md', 'second.md'])
  try {
    await started.promise
    store.setEditorDraft(tabId, 'second\ntyped during batch\n')
    store.markFileDirty(tabId, true)
    release.resolve()
    await deletion
    expect(disk.has('/repo/second.md')).toBe(false)
    await undoFileExplorer()
    expect(disk.get('/repo/second.md')?.toString()).toBe('second\ntyped during batch\n')
  } finally {
    release.resolve()
    window.removeEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, saveTab)
  }
})

it('keeps Undo off older operations while a delete runs and after it fails', async () => {
  const disk = new Map([['/repo/notes.md', Buffer.from('notes\n')]])
  const { startDelete } = renderDeletionOnDisk(disk)
  const undoOlder = vi.fn(async () => {})
  commitFileExplorerOp(getFileExplorerHistoryMark(), { undo: undoOlder, redo: async () => {} })
  const deletePath = vi.spyOn(window.api.fs, 'deletePath')
  const writeFile = vi.spyOn(window.api.fs, 'writeFile')
  const pressUndo = (): boolean =>
    tryHandleUndoAfterFileOperation({
      event: new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true }),
      platform: 'darwin',
      keybindings: undefined
    })
  const holdDelete = async (): Promise<PromiseWithResolvers<void>> => {
    const held = Promise.withResolvers<void>()
    deletePath.mockClear().mockImplementationOnce(async ({ targetPath }) => {
      await held.promise
      disk.delete(targetPath)
    })
    startDelete('notes.md')
    await vi.waitFor(() => expect(deletePath).toHaveBeenCalled())
    return held
  }

  await act(async () => {
    const held = await holdDelete()
    expect(pressUndo()).toBe(true)
    held.resolve()
    await vi.waitFor(() => expect(writeFile).toHaveBeenCalled())
  })
  expect(disk.get('/repo/notes.md')?.toString()).toBe('notes\n')

  await act(async () => {
    const held = await holdDelete()
    const undo = undoFileExplorer()
    held.reject(new Error('EACCES'))
    await expect(undo).resolves.toBe(false)
  })
  expect(pressUndo()).toBe(true)
  expect(undoOlder).not.toHaveBeenCalled()
})

it('reaches the older delete once the awaited one is undone', async () => {
  const disk = new Map([
    ['/repo/a.md', Buffer.from('a\n')],
    ['/repo/b.md', Buffer.from('b\n')]
  ])
  const { startDelete } = renderDeletionOnDisk(disk)
  const pressUndo = (): boolean =>
    tryHandleUndoAfterFileOperation({
      event: new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true }),
      platform: 'darwin',
      keybindings: undefined
    })
  const deletePath = vi.spyOn(window.api.fs, 'deletePath')
  const writeFile = vi.spyOn(window.api.fs, 'writeFile')
  await act(async () => {
    startDelete('a.md')
    await vi.waitFor(() => expect(disk.has('/repo/a.md')).toBe(false))
  })
  const held = Promise.withResolvers<void>()
  deletePath.mockClear().mockImplementationOnce(async ({ targetPath }) => {
    await held.promise
    disk.delete(targetPath)
  })
  await act(async () => {
    startDelete('b.md')
    await vi.waitFor(() => expect(deletePath).toHaveBeenCalled())
    expect(pressUndo()).toBe(true)
    expect(pressUndo()).toBe(true)
    held.resolve()
    await vi.waitFor(() => expect(writeFile).toHaveBeenCalled())
  })
  expect([...disk.keys()]).toEqual(['/repo/b.md'])
  await act(async () => {
    expect(pressUndo()).toBe(true)
    await vi.waitFor(() => expect(writeFile).toHaveBeenCalledTimes(2))
  })
  expect([...disk.keys()].sort()).toEqual(['/repo/a.md', '/repo/b.md'])
})

it.skipIf(process.platform !== 'linux')(
  'keeps a failed distinct Unicode sibling selected and leaves another open editor alone',
  async () => {
    const root = mkdtempSync(join(process.cwd(), 'orca-delete-review-fixture-'))
    const names = ['\u212B', '\u00C5', 'A\u030A']
    const [first, second, third] = names.map((name) => join(root, name))
    try {
      for (const path of [first, second, third]) {
        mkdirSync(path!)
        writeFileSync(join(path!, 'note.md'), 'original\n')
      }
      expect(readdirSync(root).length).toBe(3)
      mainLayout = await drawTabsFromMain(useAppStore)
      const store = useAppStore.getState()
      const editorPath = join(third!, 'note.md')
      store.openFile({
        filePath: editorPath,
        relativePath: `${names[2]}/note.md`,
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        language: 'markdown',
        mode: 'edit'
      })
      await mainLayout.settle()
      const tabId = useAppStore.getState().openFiles[0].id
      store.setEditorDraft(tabId, 'dirty draft\n')
      store.markFileDirty(tabId, true)
      const { closeFile, deleteNodes } = renderDeletionOnDisk(new Map())
      vi.spyOn(window.api.fs, 'readDir').mockImplementation(async ({ dirPath }) =>
        readdirSync(dirPath).map((name) => ({ name, isDirectory: true, isSymlink: false }))
      )
      vi.spyOn(window.api.fs, 'deletePath').mockImplementation(async ({ targetPath }) => {
        if (targetPath === second) {
          throw new Error('synthetic denied')
        }
        rmSync(targetPath, { recursive: true })
      })
      const saveTab = (event: Event): void => {
        if (!(event instanceof CustomEvent)) {
          return
        }
        const detail: EditorSaveFileDetail = event.detail
        detail.claim()
        writeFileSync(editorPath, useAppStore.getState().editorDrafts[detail.fileId])
        detail.resolve()
      }
      window.addEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, saveTab)
      try {
        const retained = await deleteNodes(
          [first!, second!].map((path, index) => ({
            ...fileNode(names[index]!),
            path,
            isDirectory: true
          }))
        )
        const observed = {
          firstGone: !existsSync(first!),
          secondRemains: existsSync(second!),
          thirdBytes: readFileSync(editorPath, 'utf8'),
          retained: [...retained],
          closeIds: closeFile.mock.calls.flat()
        }
        expect(observed).toEqual({
          firstGone: true,
          secondRemains: true,
          thirdBytes: 'original\n',
          retained: [second],
          closeIds: []
        })
      } finally {
        window.removeEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, saveTab)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('keeps a true canonical alias editor in deletion protection and rejects an unprovable alias', async () => {
  const { getFileExplorerDeletionEditorsForDelete } =
    await import('./file-explorer-deletion-editors')
  mainLayout = await drawTabsFromMain(useAppStore)
  const store = useAppStore.getState()
  store.openFile({
    filePath: '/repo/cafe\u0301/note.md',
    relativePath: 'cafe\u0301/note.md',
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    language: 'markdown',
    mode: 'edit'
  })
  await mainLayout.settle()
  const id = useAppStore.getState().openFiles[0].id
  store.markFileDirty(id, true)
  const context = {
    target: { kind: 'local' as const },
    expectedExecutionHostId: 'local' as const,
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    worktreePath: '/repo'
  }
  // A normalization-insensitive host returns one listed entry and resolves both spellings.
  vi.stubGlobal('api', {
    fs: {
      readDir: async () => [{ name: 'cafe\u0301', isDirectory: true, isSymlink: false }],
      pathExists: async () => true
    }
  })
  const selected = await getFileExplorerDeletionEditorsForDelete(
    useAppStore.getState,
    '/repo/café',
    context
  )
  expect(selected.map((file) => [file.id, file.isDirty])).toEqual([[id, true]])
  vi.stubGlobal('api', {
    fs: {
      readDir: async () => {
        throw new Error('listing unavailable')
      },
      pathExists: async () => true
    }
  })
  await expect(
    getFileExplorerDeletionEditorsForDelete(useAppStore.getState, '/repo/café', context)
  ).rejects.toThrow('listing unavailable')
})
