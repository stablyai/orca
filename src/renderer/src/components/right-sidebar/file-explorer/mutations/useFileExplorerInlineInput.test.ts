// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  fileExplorerHasRedo,
  undoFileExplorer
} from './fileExplorerUndoRedo'
import type * as UndoRedoModule from './fileExplorerUndoRedo'
import type { InlineInput } from './file-explorer-inline-input-row'
import { useFileExplorerInlineInput } from './useFileExplorerInlineInput'

vi.mock('./fileExplorerUndoRedo', async (importOriginal) => {
  const actual = await importOriginal<typeof UndoRedoModule>()
  return { ...actual, commitFileExplorerOp: vi.fn(actual.commitFileExplorerOp) }
})

afterEach(() => {
  clearFileExplorerUndoHistory()
  vi.mocked(commitFileExplorerOp).mockClear()
  vi.unstubAllGlobals()
})

function renderInlineInput(): {
  files: Map<string, string>
  dirs: Set<string>
  create: (type: 'file' | 'folder', name: string) => Promise<void>
} {
  const files = new Map<string, string>()
  const dirs = new Set<string>()
  const isInside = (path: string, dir: string): boolean => path.startsWith(`${dir}/`)
  vi.stubGlobal('api', {
    fs: {
      createFile: async ({ filePath }: { filePath: string }) => {
        files.set(filePath, '')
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
      readDir: async ({ dirPath }: { dirPath: string }) =>
        [...files.keys()].filter((path) => isInside(path, dirPath)).map((path) => ({ path })),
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
  const { result } = renderHook(() => {
    const [inlineInput, setInlineInput] = useState<InlineInput | null>(null)
    return useFileExplorerInlineInput({
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: '/repo',
      expanded: new Set(),
      rowProjection: createFileExplorerRowProjection([]),
      scrollRef: { current: null },
      refreshDir: async () => {},
      inlineInput,
      setInlineInput
    })
  })
  const create = async (type: 'file' | 'folder', name: string): Promise<void> => {
    const commits = vi.mocked(commitFileExplorerOp).mock.calls.length
    act(() => result.current.startNew(type, '/repo', 0))
    await act(async () => result.current.handleInlineSubmit(name))
    await vi.waitFor(() => expect(commitFileExplorerOp).toHaveBeenCalledTimes(commits + 1))
  }
  return { files, dirs, create }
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

it('undoes a New File already deleted outside the explorer and keeps Redo', async () => {
  const { files, create } = renderInlineInput()

  await create('file', 'gone.md')
  files.delete('/repo/gone.md')

  await expect(undoFileExplorer()).resolves.toBe(true)
  expect(fileExplorerHasRedo()).toBe(true)
})
