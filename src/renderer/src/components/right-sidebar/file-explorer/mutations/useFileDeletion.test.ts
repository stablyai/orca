// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { ORCA_EDITOR_SAVE_FILE_EVENT } from '@/components/editor/autosave/editor-autosave'
import type { EditorSaveFileDetail } from '@/components/editor/autosave/editor-autosave'
import {
  clearFileExplorerUndoHistory,
  redoFileExplorer,
  undoFileExplorer
} from './fileExplorerUndoRedo'
import { useFileDeletion } from './useFileDeletion'
import type { TreeNode } from '../tree/file-explorer-types'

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
vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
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
  startDelete: (name: string, isSymlink?: boolean) => void
  waitForDeleteEnd: () => Promise<void>
  holdNextRefresh: () => { started: Promise<void>; release: () => void }
} {
  vi.stubGlobal('api', {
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
  const setSelectedPaths = vi.fn()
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
      openFiles: [],
      closeFile,
      refreshDir,
      setSelectedPaths,
      isWindows: false,
      treeRef: { current: null }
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
  return {
    closeFile,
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

it('undoes a delete from a search row at the root of a Windows drive', async () => {
  const disk = new Map([['C:\\notes.md', Buffer.from('notes\n')]])
  const { deleteSearchRow } = renderDeletionOnDisk(disk)

  await deleteSearchRow('notes.md', 'C:\\notes.md')
  expect(disk.has('C:\\notes.md')).toBe(false)
  await undoFileExplorer()
  expect(disk.get('C:\\notes.md')?.toString()).toBe('notes\n')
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
  expect(closeFile).toHaveBeenCalledTimes(1)
})

it('keeps a batch text delete undoable while its unrestorable delete protects older history', async () => {
  const disk = new Map([
    ['/repo/older.txt', Buffer.from('older\n')],
    ['/repo/x.txt', Buffer.from('x\n')],
    ['/repo/latin1.bin', Buffer.from('café\n', 'latin1')]
  ])
  const { deleteFile, deleteBatch } = renderDeletionOnDisk(disk)

  await deleteFile('older.txt')
  await deleteBatch(['x.txt', 'latin1.bin'])
  expect(disk.has('/repo/latin1.bin')).toBe(false)
  await expect(undoFileExplorer()).resolves.toBe(true)
  expect(disk.get('/repo/x.txt')?.toString()).toBe('x\n')
  await expect(undoFileExplorer()).resolves.toBe(false)
  expect(disk.has('/repo/older.txt')).toBe(false)
})

it('does not let Undo during the refresh after an unrestorable delete revert an older change', async () => {
  const disk = new Map([
    ['/repo/older.txt', Buffer.from('older\n')],
    // A link reads as its target's text, so its delete records no undo entry.
    ['/repo/link.md', Buffer.from('# rules\n')]
  ])
  const { deleteFile, startDelete, waitForDeleteEnd, holdNextRefresh } = renderDeletionOnDisk(disk)
  await deleteFile('older.txt')

  const refresh = holdNextRefresh()
  await act(async () => {
    startDelete('link.md', true)
    await refresh.started
    await expect(undoFileExplorer()).resolves.toBe(false)
    expect(disk.has('/repo/older.txt')).toBe(false)
    refresh.release()
    await waitForDeleteEnd()
  })
})
