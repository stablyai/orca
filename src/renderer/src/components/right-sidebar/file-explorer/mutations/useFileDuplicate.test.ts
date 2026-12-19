// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  getFileExplorerHistoryMark,
  fileExplorerHasUndo,
  undoFileExplorer
} from './fileExplorerUndoRedo'
import { useFileDuplicate } from './useFileDuplicate'
import type { TreeNode } from '../tree/file-explorer-types'

afterEach(() => {
  clearFileExplorerUndoHistory()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

function fileNode(name: string): TreeNode {
  return {
    name,
    path: `/repo/${name}`,
    relativePath: name,
    isDirectory: false,
    isSymlink: false,
    depth: 0,
    operationOwner: { kind: 'local' }
  }
}

it('keeps Undo from reverting an older change after a duplicate, which records no undo op', async () => {
  vi.stubGlobal('api', {
    fs: {
      pathExists: async () => false,
      copy: async () => {}
    }
  })
  const olderUndo = vi.fn(async () => {})
  const { result } = renderHook(() =>
    useFileDuplicate({
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: '/repo',
      refreshDir: async () => {}
    })
  )

  commitFileExplorerOp(getFileExplorerHistoryMark(), { undo: olderUndo, redo: async () => {} })
  await act(async () => {
    result.current(fileNode('x.ts'))
    await vi.waitFor(() => expect(fileExplorerHasUndo()).toBe(false))
  })

  await expect(undoFileExplorer()).resolves.toBe(false)
  expect(olderUndo).not.toHaveBeenCalled()
})
