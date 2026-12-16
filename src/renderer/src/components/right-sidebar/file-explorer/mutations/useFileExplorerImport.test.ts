// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store'
import type { ImportItemResult } from '../../../../../../shared/file-import/filesystem-import-result'
import type { PreparedDroppedPaths } from '../../../../../../shared/file-import/native-file-drop-preparation'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  getFileExplorerHistoryMark,
  undoFileExplorer
} from './fileExplorerUndoRedo'
import { useFileExplorerImport } from './useFileExplorerImport'

type CapturedDropOwner = {
  captureDestination: (event: DragEvent) => unknown
  onDrop: (prepared: PreparedDroppedPaths, context: { destination?: unknown }) => Promise<void>
}

const { dropOwner, importResults, importExternalPathsToRuntime, toastError } = vi.hoisted(() => {
  const owner: { current: CapturedDropOwner | null } = { current: null }
  const results: { current: ImportItemResult[] } = { current: [] }
  return {
    dropOwner: owner,
    importResults: results,
    importExternalPathsToRuntime: vi.fn(async (..._args: unknown[]) => ({
      results: results.current
    })),
    toastError: vi.fn()
  }
})

vi.mock('@/lib/files/drop/use-os-file-drop-owner', () => ({
  createOsFileDropSequence: () => ({ deliveryTail: Promise.resolve() }),
  useOsFileDropOwner: (_ref: unknown, options: CapturedDropOwner) => {
    dropOwner.current = options
    return () => {}
  }
}))

vi.mock('@/runtime/files/imports/runtime-file-import-client', () => ({
  importExternalPathsToRuntime
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

afterEach(() => {
  clearFileExplorerUndoHistory()
  useAppStore.setState(useAppStore.getInitialState(), true)
  dropOwner.current = null
  importExternalPathsToRuntime.mockClear()
  toastError.mockClear()
})

function renderDropOwner(): CapturedDropOwner {
  renderHook(() =>
    useFileExplorerImport({
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: '/repo',
      refreshDir: async () => {},
      clearNativeDragState: () => {},
      setSelectedPath: () => {},
      operationOwner: { kind: 'local' }
    })
  )
  if (!dropOwner.current) {
    throw new Error('drop owner was not registered')
  }
  return dropOwner.current
}

it('imports a drop as a person’s act, which may wake a host stopped idle', async () => {
  const owner = renderDropOwner()
  const destination = owner.captureDestination(new DragEvent('drop'))
  await owner.onDrop({ paths: ['/src/a.txt'], failures: [] }, { destination })
  expect(importExternalPathsToRuntime.mock.calls[0][3]).toMatchObject({ wake: true })
})

it('shows a drop that failed as its host was still starting, never dropping it silently', async () => {
  const owner = renderDropOwner()
  const destination = owner.captureDestination(new DragEvent('drop'))
  importExternalPathsToRuntime.mockRejectedValueOnce(
    new Error('The WSL host on Windows is still starting. Try again in a moment.')
  )
  await owner.onDrop({ paths: ['/src/a.txt'], failures: [] }, { destination })
  expect(toastError).toHaveBeenCalledWith(
    'The WSL host on Windows is still starting. Try again in a moment.'
  )
})

it('keeps Undo from reverting a change made before a partly failed batch import', async () => {
  renderHook(() =>
    useFileExplorerImport({
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: '/repo',
      refreshDir: async () => {},
      clearNativeDragState: () => {},
      setSelectedPath: () => {},
      operationOwner: { kind: 'local' }
    })
  )
  const owner = dropOwner.current
  if (!owner) {
    throw new Error('drop owner was not registered')
  }
  const undone: string[] = []
  const commitNamedOp = (name: string): void =>
    commitFileExplorerOp(getFileExplorerHistoryMark(), {
      undo: async () => {
        undone.push(name)
      },
      redo: async () => {}
    })
  commitNamedOp('before drop')
  const destination = owner.captureDestination(new DragEvent('drop'))
  // A rename committed while the drop is still being prepared happened after the user dropped.
  commitNamedOp('during prep')
  importResults.current = [
    {
      sourcePath: '/src/a.txt',
      status: 'imported',
      destPath: '/repo/a.txt',
      kind: 'file',
      renamed: false
    },
    { sourcePath: '/src/b.txt', status: 'failed', reason: 'EACCES' }
  ]

  await owner.onDrop({ paths: ['/src/a.txt', '/src/b.txt'], failures: [] }, { destination })

  await expect(undoFileExplorer()).resolves.toBe(true)
  await expect(undoFileExplorer()).resolves.toBe(false)
  expect(undone).toEqual(['during prep'])
})
