import { beforeEach, expect, it, vi } from 'vitest'
import {
  FILE_WRITE_REFUSED_CODE,
  FileWriteRefusedError
} from '../../../../../shared/file-write/file-write-disk-precondition'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  getFileExplorerHistoryMark,
  fileExplorerHasUndo,
  undoFileExplorer
} from '../../../components/right-sidebar/file-explorer/mutations/fileExplorerUndoRedo'
import { renameRuntimePath } from './runtime-file-mutation-client'

const { callRuntimeFileMutation } = vi.hoisted(() => ({ callRuntimeFileMutation: vi.fn() }))
vi.mock('./runtime-file-mutation-rpc', () => ({ callRuntimeFileMutation }))

const MESSAGE = "A file or folder named 'things.md' already exists in this location"

const context = {
  target: { kind: 'environment' as const, environmentId: 'env-1' },
  worktreeId: 'repo::/srv/app',
  worktreePath: '/srv/app'
}

beforeEach(() => {
  clearFileExplorerUndoHistory()
  callRuntimeFileMutation.mockReset()
})

it('keeps an Undo the host refused on the stack so it can be retried', async () => {
  callRuntimeFileMutation.mockRejectedValue(
    new RuntimeRpcCallError({
      id: 'rename',
      ok: false,
      error: { code: FILE_WRITE_REFUSED_CODE, message: MESSAGE }
    })
  )
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: () => renameRuntimePath(context, '/srv/app/notes.md', '/srv/app/things.md'),
    redo: async () => {}
  })

  const undo = undoFileExplorer()

  await expect(undo).rejects.toBeInstanceOf(FileWriteRefusedError)
  await expect(undo).rejects.toThrow(MESSAGE)
  expect(fileExplorerHasUndo()).toBe(true)
})
