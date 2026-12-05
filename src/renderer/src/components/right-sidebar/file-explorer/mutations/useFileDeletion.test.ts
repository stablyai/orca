// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { clearFileExplorerUndoHistory, undoFileExplorer } from './fileExplorerUndoRedo'
import { useFileDeletion } from './useFileDeletion'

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
