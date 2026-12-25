import { beforeEach, expect, it } from 'vitest'
import {
  beginFileExplorerMove,
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  dropFileExplorerHistoryThrough,
  fileExplorerHasRedo,
  fileExplorerHasUndo,
  getFileExplorerHistoryMark,
  markFileExplorerDeletion,
  redoFileExplorer,
  undoFileExplorer
} from './fileExplorerUndoRedo'
import { FileWriteRefusedError } from '../../../../../../shared/file-write/file-write-disk-precondition'

function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => {}
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { wait, open }
}

beforeEach(() => {
  clearFileExplorerUndoHistory()
})

it('does not put back a Redo that was still finishing when an unrestorable delete reset history', async () => {
  const finishing = gate()
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {},
    redo: () => finishing.wait
  })
  const mark = getFileExplorerHistoryMark()
  await undoFileExplorer()

  const redo = redoFileExplorer()
  dropFileExplorerHistoryThrough(mark)
  finishing.open()

  await expect(redo).resolves.toBe(true)
  expect(fileExplorerHasUndo()).toBe(false)
})

it('does not restore a refused Undo onto history that was reset while it ran', async () => {
  const finishing = gate()
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {
      await finishing.wait
      throw new FileWriteRefusedError()
    },
    redo: async () => {}
  })

  const undo = undoFileExplorer()
  clearFileExplorerUndoHistory()
  finishing.open()

  await expect(undo).rejects.toBeInstanceOf(FileWriteRefusedError)
  expect(fileExplorerHasUndo()).toBe(false)
})

it('keeps a refused Undo retryable when a partial drop only removes older history', async () => {
  const finishing = gate()
  commitFileExplorerOp(getFileExplorerHistoryMark(), { undo: async () => {}, redo: async () => {} })
  const deleteMark = getFileExplorerHistoryMark()
  let firstAttempt = true
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {
      if (firstAttempt) {
        firstAttempt = false
        await finishing.wait
        throw new FileWriteRefusedError()
      }
    },
    redo: async () => {}
  })

  const undo = undoFileExplorer()
  dropFileExplorerHistoryThrough(deleteMark)
  finishing.open()

  await expect(undo).rejects.toBeInstanceOf(FileWriteRefusedError)
  await expect(undoFileExplorer()).resolves.toBe(true)
  await expect(undoFileExplorer()).resolves.toBe(false)
})

it('does not revive a refused Undo when an older partial drop finishes after a newer one', async () => {
  const finishing = gate()
  const oldMark = getFileExplorerHistoryMark()
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {
      await finishing.wait
      throw new FileWriteRefusedError()
    },
    redo: async () => {}
  })
  const newMark = getFileExplorerHistoryMark()

  const undo = undoFileExplorer()
  dropFileExplorerHistoryThrough(newMark)
  dropFileExplorerHistoryThrough(oldMark)
  finishing.open()

  await expect(undo).rejects.toBeInstanceOf(FileWriteRefusedError)
  expect(fileExplorerHasUndo()).toBe(false)
})

it('keeps a newer edit on top when an older Undo is refused', async () => {
  const finishing = gate()
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {
      await finishing.wait
      throw new FileWriteRefusedError()
    },
    redo: async () => {}
  })

  const undo = undoFileExplorer()
  let newerUndone = false
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {
      newerUndone = true
    },
    redo: async () => {}
  })
  finishing.open()

  await expect(undo).rejects.toBeInstanceOf(FileWriteRefusedError)
  await expect(undoFileExplorer()).resolves.toBe(true)
  expect(newerUndone).toBe(true)
})

it('does not start an older Undo while the latest Undo is still running', async () => {
  const finishing = gate()
  const calls: string[] = []
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => void calls.push('older'),
    redo: async () => {}
  })
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {
      await finishing.wait
      calls.push('latest')
    },
    redo: async () => {}
  })

  const first = undoFileExplorer()
  const second = await undoFileExplorer()
  finishing.open()
  await first
  expect(second).toBe(false)
  expect(calls).toEqual(['latest'])
  await expect(undoFileExplorer()).resolves.toBe(true)
  expect(calls).toEqual(['latest', 'older'])
})

it('does not restore redo for an older change after a new edit commits during Undo', async () => {
  const finishing = gate()
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: () => finishing.wait,
    redo: async () => {}
  })

  const undo = undoFileExplorer()
  commitFileExplorerOp(getFileExplorerHistoryMark(), { undo: async () => {}, redo: async () => {} })
  finishing.open()

  await expect(undo).resolves.toBe(true)
  expect(fileExplorerHasRedo()).toBe(false)
})

it('keeps a redone change below a newer edit that committed during Redo', async () => {
  const finishing = gate()
  const undone: string[] = []
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => void undone.push('older'),
    redo: async () => {}
  })
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => void undone.push('redone'),
    redo: () => finishing.wait
  })
  await undoFileExplorer()
  undone.length = 0

  const redo = redoFileExplorer()
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => void undone.push('newer'),
    redo: async () => {}
  })
  finishing.open()

  await expect(redo).resolves.toBe(true)
  await undoFileExplorer()
  await undoFileExplorer()
  expect(undone).toEqual(['newer', 'redone'])
  expect(fileExplorerHasUndo()).toBe(true)
  await undoFileExplorer()
  expect(undone).toEqual(['newer', 'redone', 'older'])
})

it('does not offer Redo for an Undo that finished after an unrestorable delete', async () => {
  const finishing = gate()
  const mark = getFileExplorerHistoryMark()
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: () => finishing.wait,
    redo: async () => {}
  })

  const undo = undoFileExplorer()
  dropFileExplorerHistoryThrough(mark)
  finishing.open()

  await expect(undo).resolves.toBe(true)
  expect(fileExplorerHasRedo()).toBe(false)
})

it('leaves out an op that finished after a worktree switch cleared history', async () => {
  const undone: string[] = []
  const startedInOldWorktree = getFileExplorerHistoryMark()
  clearFileExplorerUndoHistory()
  const startedInNewWorktree = getFileExplorerHistoryMark()

  commitFileExplorerOp(startedInOldWorktree, {
    undo: async () => void undone.push('old worktree'),
    redo: async () => {}
  })
  commitFileExplorerOp(startedInNewWorktree, {
    undo: async () => void undone.push('new worktree'),
    redo: async () => {}
  })

  await expect(undoFileExplorer()).resolves.toBe(true)
  await expect(undoFileExplorer()).resolves.toBe(false)
  expect(undone).toEqual(['new worktree'])
})

it('undoes folder moves between edits at the old and new paths even when the replies arrive in reverse', async () => {
  const undone: string[] = []
  const op = (path: string) => ({
    undo: async () => {
      undone.push(path)
    },
    redo: async () => {}
  })
  const move = beginFileExplorerMove('/docs', '/guides')
  const finish = move.beginRename()
  const before = markFileExplorerDeletion([{ path: '/docs/a.md' }])
  const after = markFileExplorerDeletion([{ path: '/guides/b.md' }])
  commitFileExplorerOp(after.sequence, op('restore guides/b.md'))
  finish()
  await move.commit(op('move guides to docs'))
  commitFileExplorerOp(before.sequence, op('restore docs/a.md'))
  await undoFileExplorer()
  await undoFileExplorer()
  await undoFileExplorer()
  expect(undone).toEqual(['restore guides/b.md', 'move guides to docs', 'restore docs/a.md'])
})
