// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { basename } from '@/lib/path'
import { useAppStore } from '@/store'
import {
  initialContentForNewFile,
  NEW_IPYNB_CONTENT
} from '../../../../../../shared/editor/notebooks/new-ipynb-content'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  undoFileExplorer
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import type * as UndoRedoModule from '@/lib/files/explorer/fileExplorerUndoRedo'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import { useFileExplorerInlineInput } from './useFileExplorerInlineInput'

vi.mock('@/lib/files/explorer/fileExplorerUndoRedo', async (importOriginal) => {
  const actual = await importOriginal<typeof UndoRedoModule>()
  return { ...actual, commitFileExplorerOp: vi.fn(actual.commitFileExplorerOp) }
})

afterEach(() => {
  clearFileExplorerUndoHistory()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.mocked(commitFileExplorerOp).mockClear()
  vi.unstubAllGlobals()
})

function renderInlineInput(): {
  files: Map<string, string>
  dirs: Set<string>
  create: (type: 'file' | 'folder', name: string) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
} {
  const files = new Map<string, string>()
  const dirs = new Set<string>()
  const isInside = (path: string, dir: string): boolean => path.startsWith(`${dir}/`)
  vi.stubGlobal('api', {
    ui: {
      onAppMenuPaste: () => () => {},
      onWindowShortcutConsumed: () => () => {}
    },
    fs: {
      createFile: async ({ filePath }: { filePath: string }) => {
        files.set(filePath, initialContentForNewFile(basename(filePath)))
      },
      createDir: async ({ dirPath }: { dirPath: string }) => {
        dirs.add(dirPath)
      },
      stat: async ({ filePath }: { filePath: string }) => {
        if (!files.has(filePath)) {
          throw new Error(`ENOENT: no such file or directory, stat '${filePath}'`)
        }
        return {
          size: new TextEncoder().encode(files.get(filePath) ?? '').byteLength,
          isDirectory: false,
          mtime: 0
        }
      },
      readFile: async ({ filePath }: { filePath: string }) => {
        if (!files.has(filePath)) {
          throw new Error(`ENOENT: no such file or directory, open '${filePath}'`)
        }
        return { content: files.get(filePath), isBinary: false }
      },
      readDir: async ({ dirPath }: { dirPath: string }) =>
        [...files.keys()].filter((path) => isInside(path, dirPath)).map((path) => ({ path })),
      rename: async ({ oldPath, newPath }: { oldPath: string; newPath: string }) => {
        dirs.delete(oldPath)
        dirs.add(newPath)
      },
      deletePath: async ({ targetPath }: { targetPath: string }) => {
        for (const path of files.keys()) {
          if (path === targetPath || isInside(path, targetPath)) {
            files.delete(path)
          }
        }
        dirs.delete(targetPath)
      }
    }
  })
  const { result } = renderHook(() =>
    useFileExplorerInlineInput({
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: '/repo',
      expanded: new Set(),
      scrollRef: { current: null },
      refreshDir: async () => {}
    })
  )
  const create = async (type: 'file' | 'folder', name: string): Promise<void> => {
    const commits = vi.mocked(commitFileExplorerOp).mock.calls.length
    act(() => result.current.startNew(type, '/repo', 0))
    await act(async () => result.current.handleInlineSubmit(name))
    await vi.waitFor(() => expect(commitFileExplorerOp).toHaveBeenCalledTimes(commits + 1))
  }
  const rename = async (from: string, to: string): Promise<void> => {
    const commits = vi.mocked(commitFileExplorerOp).mock.calls.length
    act(() =>
      result.current.startRename({
        name: from,
        path: `/repo/${from}`,
        relativePath: from,
        isDirectory: true,
        depth: 0
      })
    )
    await act(async () => result.current.handleInlineSubmit(to))
    await vi.waitFor(() => expect(commitFileExplorerOp).toHaveBeenCalledTimes(commits + 1))
  }
  return { files, dirs, create, rename }
}

it('undoes a New File or New Folder only while it is still empty', async () => {
  const { files, dirs, create } = renderInlineInput()

  await create('folder', 'docs')
  files.set('/repo/docs/plan.md', 'notes')
  await create('file', 'notes.md')
  files.set('/repo/notes.md', 'typed text')

  await expect(undoFileExplorer()).rejects.toThrow(
    "'notes.md' has content added after it was created, so Undo kept it."
  )
  await expect(undoFileExplorer()).rejects.toThrow(
    "'docs' has content added after it was created, so Undo kept it."
  )
  expect(files.get('/repo/notes.md')).toBe('typed text')
  expect(files.get('/repo/docs/plan.md')).toBe('notes')
  expect(dirs.has('/repo/docs')).toBe(true)

  await create('file', 'empty.png')
  await undoFileExplorer()
  expect(files.has('/repo/empty.png')).toBe(false)
})

it('keeps the same files selected through a rename and its Undo, so Delete hits no other', async () => {
  const { dirs, rename } = renderInlineInput()
  const rows = createFileExplorerRowProjection([])
  const { result } = renderHook(() =>
    useFileExplorerSelection(rows, false, 'unresolved', FLOATING_TERMINAL_WORKTREE_ID, '/repo')
  )
  act(() => result.current.setSelectedPaths(new Set(['/repo/docs', '/repo/docs-2'])))

  await rename('docs', 'manual')
  expect(dirs.has('/repo/manual')).toBe(true)
  expect([...result.current.selectedPaths]).toEqual(['/repo/manual', '/repo/docs-2'])

  await act(undoFileExplorer)
  expect([...result.current.selectedPaths]).toEqual(['/repo/docs', '/repo/docs-2'])

  await rename('docs', 'closed/docs')
  expect(dirs.has('/repo/closed/docs')).toBe(true)
  expect(result.current.selectedPaths.has('/repo/closed/docs')).toBe(false)
})

it('keeps a New File whose open tab holds an unsaved draft', async () => {
  const { files, create } = renderInlineInput()

  await create('file', 'clean.md')
  await undoFileExplorer()
  expect(files.has('/repo/clean.md')).toBe(false)

  await create('file', 'draft.md')
  // Main owns tab layout, so seed the open, unsaved tab its editor would hold.
  useAppStore.setState((state) => ({
    openFiles: [
      ...state.openFiles.filter((f) => f.filePath !== '/repo/draft.md'),
      {
        id: `${FLOATING_TERMINAL_WORKTREE_ID}::/repo/draft.md`,
        filePath: '/repo/draft.md',
        relativePath: 'draft.md',
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        language: 'markdown',
        isDirty: true,
        mode: 'edit'
      }
    ]
  }))

  await expect(undoFileExplorer()).rejects.toThrow(
    "'draft.md' has content added after it was created, so Undo kept it."
  )
  expect(files.get('/repo/draft.md')).toBe('')
})

it.each([
  { file: 'x.ipynb', edit: (template: string) => template.replace('cell-1', 'cell-2') },
  { file: 'notes.txt', edit: () => NEW_IPYNB_CONTENT }
])(
  'keeps a New File of $file whose content differs from what the create wrote',
  async ({ file, edit }) => {
    const { files, create } = renderInlineInput()
    const path = `/repo/${file}`

    await create('file', file)
    files.set(path, edit(files.get(path) ?? ''))

    await expect(undoFileExplorer()).rejects.toThrow(
      `'${file}' has content added after it was created, so Undo kept it.`
    )
    expect(files.has(path)).toBe(true)
  }
)
