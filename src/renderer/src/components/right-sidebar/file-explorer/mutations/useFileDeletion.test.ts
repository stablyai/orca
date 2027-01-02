// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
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
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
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
  useConfirmationDialog: () => async () => {
    whileConfirming?.()
    return true
  }
}))

let whileConfirming: (() => void) | null = null

let mainLayout: TabsDrawnFromMain | null = null

afterEach(() => {
  whileConfirming = null
  mainLayout?.close()
  mainLayout = null
  clearFileExplorerUndoHistory()
  clearRuntimeCompatibilityCache()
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
  expect(closeFile).toHaveBeenCalledWith(tabId, { pinConfirmed: true })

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

it('closes deleted files’ host tabs past their pins, without force', async () => {
  // Data loss: `force` would close the tab too, but also drop text typed on the host.
  const environmentId = 'env-remote'
  const status = createCompatibleRuntimeStatusResponse()
  const closes: unknown[] = []
  vi.stubGlobal('api', {
    ...window.api,
    ui: { onAppMenuPaste: () => () => {}, onWindowShortcutConsumed: () => () => {} },
    runtimeEnvironments: {
      call: async ({ method, params }: { method: string; params?: unknown }) => {
        if (method === 'session.tabs.close') {
          closes.push(params)
        }
        return method === 'status.get'
          ? status
          : { ok: true, result: { ok: true, closed: true }, _meta: status._meta }
      }
    }
  })
  mainLayout = await drawTabsFromMain(useAppStore)
  useAppStore.setState({
    worktreesByRepo: {
      repo: [
        makeWorktree({ id: 'wt-1', repoId: 'repo', path: '/repo', hostId: 'runtime:env-remote' })
      ]
    }
  })
  const open = (name: string, placementWorkspaceId?: string): void => {
    useAppStore.getState().openFile(
      {
        filePath: `/repo/${name}`,
        relativePath: name,
        worktreeId: 'wt-1',
        runtimeEnvironmentId: environmentId,
        language: 'markdown',
        mode: 'edit'
      },
      { placementWorkspaceId }
    )
  }
  open('notes.md')
  open('shared.md')
  await mainLayout.settle()
  // A file also open in another workspace closes through closeUnifiedTabs.
  open('shared.md', 'wt-2')
  for (const tab of useAppStore.getState().unifiedTabsByWorktree['wt-1'] ?? []) {
    useAppStore.getState().pinTab(tab.id)
  }
  await mainLayout.settle()
  expect(useAppStore.getState().unifiedTabsByWorktree['wt-2']).toHaveLength(1)
  useAppStore.setState((state) => ({
    openFiles: state.openFiles.map((file) => ({ ...file, mirroredFromRuntimeSession: true }))
  }))
  const { result } = renderHook(() =>
    useFileDeletion({
      activeWorktreeId: 'wt-1',
      closeFile: useAppStore.getState().closeFile,
      refreshDir: async () => {},
      setSelectedPaths: () => {},
      isWindows: false
    })
  )
  act(() => {
    void result.current.requestDeleteAll(
      ['notes.md', 'shared.md'].map((name) => ({
        ...fileNode(name),
        operationOwner: { kind: 'runtime', environmentId, executionHostId: 'runtime:env-remote' }
      }))
    )
  })
  await vi.waitFor(() => expect(closes).toHaveLength(2), 10_000)
  for (const close of closes) {
    expect(close).toMatchObject({ reason: 'user', pinConfirmed: true })
    expect(close).not.toHaveProperty('force')
  }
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

it('deletes a file in a paired-server folder workspace that shares an id with a local copy', async () => {
  const environmentId = 'env-remote'
  const status = createCompatibleRuntimeStatusResponse()
  const remoteFiles = new Map([['todo.md', 'notes\n']])
  const deleted: unknown[] = []
  const restored: unknown[] = []
  vi.stubGlobal('api', {
    ...window.api,
    ui: { onAppMenuPaste: () => () => {}, onWindowShortcutConsumed: () => () => {} },
    runtimeEnvironments: {
      call: async ({ method, params }: { method: string; params?: Record<string, unknown> }) => {
        if (method === 'status.get') {
          return status
        }
        if (method === 'files.delete') {
          deleted.push(params)
          remoteFiles.delete(String(params?.relativePath ?? ''))
          return { ok: true, result: { ok: true }, _meta: status._meta }
        }
        if (method === 'files.read') {
          const content = remoteFiles.get(String(params?.relativePath ?? ''))
          if (content === undefined) {
            return {
              ok: false,
              error: { code: 'not_found', message: 'ENOENT: no such file or directory' },
              _meta: status._meta
            }
          }
          return { ok: true, result: { content, isBinary: false }, _meta: status._meta }
        }
        if (method === 'files.stat') {
          return { ok: true, result: { mode: 0o644 }, _meta: status._meta }
        }
        if (method === 'files.write' || method === 'files.writeIfUnchanged') {
          restored.push(params)
          remoteFiles.set(String(params?.relativePath ?? ''), String(params?.content ?? ''))
          return { ok: true, result: { ok: true }, _meta: status._meta }
        }
        return { ok: true, result: { ok: true }, _meta: status._meta }
      }
    }
  })
  const baseFolder = {
    id: 'fw-twin',
    projectGroupId: 'group-1',
    name: 'Notes',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
  useAppStore.setState({
    activeWorktreeId: 'folder:fw-twin',
    activeWorkspaceExecutionHostId: 'runtime:env-remote',
    folderWorkspaces: [
      { ...baseFolder, folderPath: '/local/notes', executionHostId: 'local' },
      { ...baseFolder, folderPath: '/remote/notes', executionHostId: 'runtime:env-remote' }
    ]
  })
  const setSelectedPaths = vi.fn()
  const { result } = renderHook(() =>
    useFileDeletion({
      activeWorktreeId: 'folder:fw-twin',
      closeFile: vi.fn(),
      refreshDir: async () => {},
      setSelectedPaths,
      isWindows: false
    })
  )
  const deleteTodo = (): Promise<void> =>
    act(() =>
      result.current.requestDelete({
        ...fileNode('todo.md'),
        path: '/remote/notes/todo.md',
        operationOwner: { kind: 'runtime', environmentId, executionHostId: 'runtime:env-remote' }
      })
    )
  await deleteTodo()
  expect(deleted).toEqual([
    expect.objectContaining({
      worktree: 'id:folder:fw-twin',
      relativePath: 'todo.md'
    })
  ])
  expect(remoteFiles.has('todo.md')).toBe(false)
  await undoFileExplorer()
  expect(restored).toEqual([
    expect.objectContaining({
      worktree: 'id:folder:fw-twin',
      relativePath: 'todo.md',
      content: 'notes\n'
    })
  ])
  expect(remoteFiles.get('todo.md')).toBe('notes\n')

  // The same relative path now names a file of another folder.
  whileConfirming = () =>
    useAppStore.setState((state) => ({
      folderWorkspaces: state.folderWorkspaces.map((folder) =>
        folder.executionHostId === 'local' ? folder : { ...folder, folderPath: '/remote/other' }
      )
    }))
  await deleteTodo()
  expect(deleted).toHaveLength(1)
})
