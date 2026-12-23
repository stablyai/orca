// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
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
  workspaceId?: string
): {
  closeFile: ReturnType<typeof vi.fn>
  deleteFile: (name: string, isSymlink?: boolean) => Promise<void>
  deleteBatch: (names: string[]) => Promise<void>
  startDelete: (name: string, isSymlink?: boolean) => void
  waitForDeleteEnd: () => Promise<void>
  holdNextRefresh: () => { started: Promise<void>; release: () => void }
} {
  vi.stubGlobal('api', {
    fs: {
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
      activeWorktreeId: workspaceId ?? FLOATING_TERMINAL_WORKTREE_ID,
      openFiles: workspaceId ? undefined : [],
      closeFile: workspaceId ? useAppStore.getState().closeFile : closeFile,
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

it('closes all placements on delete and redo while ordinary close keeps the other view', async () => {
  const home = 'folder:bot'
  const project = 'R::/repo'
  const disk = new Map([['/repo/a.ts', Buffer.from('hello')]])
  useAppStore.setState({
    activeWorktreeId: home,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'bot', folderPath: '/bot', executionHostId: 'local' })
    ],
    repos: [{ id: 'R', path: '/repo', displayName: 'Code', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: {
      R: [makeWorktree({ id: project, repoId: 'R', path: '/repo', isMainWorktree: true })]
    }
  })
  const { deleteFile } = renderDeletionOnDisk(disk, project)
  mainLayout = await drawTabsFromMain(useAppStore)
  const main = mainLayout
  const file = {
    filePath: '/repo/a.ts',
    relativePath: 'a.ts',
    worktreeId: project,
    language: 'typescript',
    mode: 'edit' as const
  }
  const openBoth = async () => {
    for (const placementWorkspaceId of [project, home]) {
      await useAppStore.getState().openFile(file, { placementWorkspaceId })
      await main.settle()
    }
    expect(placements()).toEqual([home, project])
  }
  const placements = () =>
    [home, project].filter((id) =>
      useAppStore.getState().unifiedTabsByWorktree[id]?.some((tab) => tab.entityId === '/repo/a.ts')
    )
  await openBoth()
  useAppStore.getState().closeFile('/repo/a.ts', { placementWorkspaceId: project })
  await main.settle()
  expect(placements()).toEqual([home])
  await openBoth()
  await deleteFile('a.ts')
  await main.settle()
  expect(disk.has('/repo/a.ts')).toBe(false)
  expect(placements()).toEqual([])
  expect(useAppStore.getState().openFiles).toEqual([])
  await expect(undoFileExplorer()).resolves.toBe(true)
  await openBoth()
  await expect(redoFileExplorer()).resolves.toBe(true)
  await main.settle()
  expect(disk.has('/repo/a.ts')).toBe(false)
  expect(placements()).toEqual([])
  expect(useAppStore.getState().openFiles).toEqual([])
})
