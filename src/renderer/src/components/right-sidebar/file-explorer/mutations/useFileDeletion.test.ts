// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { getFileExplorerOperationOwner } from '../navigation/file-explorer-operation-owner'
import { clearFileExplorerUndoHistory, undoFileExplorer } from './fileExplorerUndoRedo'
import { useFileDeletion } from './useFileDeletion'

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

afterEach(() => {
  clearFileExplorerUndoHistory()
  vi.unstubAllGlobals()
})

it('undoes a delete only when the file text can be written back as the same entry', async () => {
  const disk = new Map([
    ['/repo/latin1.txt', Buffer.from('café\n', 'latin1')],
    ['/repo/utf8.txt', Buffer.from('café\n')],
    // A link reads as its target's text.
    ['/repo/link.md', Buffer.from('# rules\n')]
  ])
  vi.stubGlobal('api', {
    fs: {
      readFile: async ({ filePath }: { filePath: string }) => ({
        content: disk.get(filePath)!.toString('utf-8'),
        isBinary: false
      }),
      writeFile: async ({ filePath, content }: { filePath: string; content: string }) => {
        disk.set(filePath, Buffer.from(content))
        return { ok: true }
      },
      deletePath: async ({ targetPath }: { targetPath: string }) => {
        disk.delete(targetPath)
      }
    }
  })
  const setSelectedPaths = vi.fn()
  const { result } = renderHook(() =>
    useFileDeletion({
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      openFiles: [],
      closeFile: () => {},
      refreshDir: async () => {},
      setSelectedPaths,
      isWindows: false
    })
  )
  const deleteFile = async (name: string, isSymlink = false): Promise<void> => {
    setSelectedPaths.mockClear()
    await act(async () => {
      result.current.requestDelete({
        name,
        path: `/repo/${name}`,
        relativePath: name,
        isDirectory: false,
        isSymlink,
        depth: 0,
        operationOwner: { kind: 'local' }
      })
      await vi.waitFor(() => expect(setSelectedPaths).toHaveBeenLastCalledWith(new Set()))
    })
  }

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

describe('Reopen Closed Tab after an explorer delete', () => {
  let main: TabsDrawnFromMain
  let root: string
  let worktreeId: string
  const setSelectedPaths = vi.fn()

  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    main = await drawTabsFromMain(useAppStore)
    root = mkdtempSync(join(tmpdir(), 'orca-explorer-delete-'))
    worktreeId = `repo-1::${root}`
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      repos: [{ id: 'repo-1', path: root, displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
      worktreesByRepo: {
        'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1', path: root })]
      }
    })
    vi.stubGlobal('api', {
      fs: {
        readFile: async () => ({ content: '', isBinary: false }),
        stat: async () => ({ size: 0, isDirectory: false, mode: 0o644, mtime: 0 }),
        deletePath: async ({ targetPath }: { targetPath: string }) => {
          rmSync(targetPath, { recursive: true, force: true })
        }
      }
    })
  })

  afterEach(() => {
    main.close()
    rmSync(root, { recursive: true, force: true })
    setSelectedPaths.mockClear()
  })

  async function openDocument(relativePath: string): Promise<string> {
    const filePath = join(root, relativePath)
    mkdirSync(join(filePath, '..'), { recursive: true })
    writeFileSync(filePath, '# doc\n')
    useAppStore.getState().openFile(
      {
        filePath,
        relativePath,
        worktreeId,
        runtimeEnvironmentId: null,
        language: 'markdown',
        mode: 'edit'
      },
      { suppressActiveRuntimeFallback: true }
    )
    await main.settle()
    return useAppStore.getState().openFiles.find((file) => file.filePath === filePath)!.id
  }

  async function closeTab(fileId: string): Promise<void> {
    useAppStore.getState().closeFile(fileId)
    await main.settle()
  }

  async function deleteFromExplorer(relativePath: string, isDirectory: boolean): Promise<void> {
    const { result } = renderHook(() =>
      useFileDeletion({
        activeWorktreeId: worktreeId,
        openFiles: useAppStore.getState().openFiles,
        closeFile: useAppStore.getState().closeFile,
        refreshDir: async () => {},
        setSelectedPaths,
        isWindows: false
      })
    )
    await act(async () => {
      result.current.requestDelete({
        name: relativePath.split('/').at(-1)!,
        path: join(root, relativePath),
        relativePath,
        isDirectory,
        isSymlink: false,
        depth: 1,
        operationOwner: getFileExplorerOperationOwner(worktreeId)
      })
      await vi.waitFor(() => expect(setSelectedPaths).toHaveBeenLastCalledWith(new Set()))
    })
    await main.settle()
  }

  async function reopenedPaths(): Promise<string[]> {
    const reopened: string[] = []
    while (useAppStore.getState().reopenClosedTab(worktreeId)) {
      await main.settle()
      reopened.push(useAppStore.getState().openFiles.at(-1)!.relativePath)
    }
    return reopened
  }

  it.each([
    {
      name: 'the open tab of a deleted file',
      open: ['docs/a.md'],
      closedFirst: [],
      deleted: { path: 'docs/a.md', isDirectory: false },
      reopened: []
    },
    {
      name: 'every open tab under a deleted folder, and a sibling that stays',
      open: ['docs/a.md', 'docs/sub/b.md', 'notes/n.md'],
      closedFirst: [],
      deleted: { path: 'docs', isDirectory: true },
      reopened: ['notes/n.md']
    },
    {
      name: 'a tab closed by hand before its folder was deleted',
      open: [],
      closedFirst: ['docs/a.md', 'notes/n.md'],
      deleted: { path: 'docs', isDirectory: true },
      reopened: ['notes/n.md']
    }
  ])('does not offer $name', async ({ open, closedFirst, deleted, reopened }) => {
    for (const relativePath of closedFirst) {
      await closeTab(await openDocument(relativePath))
    }
    for (const relativePath of open) {
      await openDocument(relativePath)
    }
    await deleteFromExplorer(deleted.path, deleted.isDirectory)
    // Tabs that survived the delete are closed by hand, so the stack holds every path still reopenable.
    for (const fileId of useAppStore.getState().openFiles.map((file) => file.id)) {
      await closeTab(fileId)
    }

    expect(await reopenedPaths()).toEqual(reopened)
  })

  it('still reopens a tab the user closed by hand', async () => {
    await closeTab(await openDocument('docs/a.md'))

    expect(await reopenedPaths()).toEqual(['docs/a.md'])
  })
})
