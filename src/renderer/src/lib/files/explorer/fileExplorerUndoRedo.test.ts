import { beforeEach, expect, it } from 'vitest'
import {
  clearFileExplorerUndoHistory,
  commitFileExplorerOp,
  dropFileExplorerHistoryThrough,
  fileExplorerHasRedo,
  fileExplorerHasUndo,
  getFileExplorerHistoryMark,
  redoFileExplorer,
  startFileExplorerOp,
  undoFileExplorer
} from './fileExplorerUndoRedo'
import { FileWriteRefusedError } from '../../../../../shared/file-write/file-write-disk-precondition'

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

it('keeps Redo when an import from the previous worktree finishes', async () => {
  const importMark = getFileExplorerHistoryMark()
  clearFileExplorerUndoHistory()
  let redone = false
  commitFileExplorerOp(getFileExplorerHistoryMark(), {
    undo: async () => {},
    redo: async () => {
      redone = true
    }
  })
  await undoFileExplorer()

  dropFileExplorerHistoryThrough(importMark)

  await redoFileExplorer()
  expect(redone).toBe(true)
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

function startOp(name: string, undone: string[]): { commit: () => void; end: () => void } {
  const started = startFileExplorerOp()
  return {
    commit: () =>
      commitFileExplorerOp(started, {
        undo: async () => void undone.push(name),
        redo: async () => {}
      }),
    end: started.end
  }
}

it('undoes a later-started op at once while an earlier one still runs', async () => {
  const undone: string[] = []
  startOp('earlier', undone)
  const later = startOp('later', undone)
  later.commit()
  later.end()

  await expect(undoFileExplorer()).resolves.toBe(true)
  expect(undone).toEqual(['later'])
})

it('undoes nothing when the awaited op fails after another op finished meanwhile', async () => {
  const undone: string[] = []
  const failing = startOp('failing', undone)
  const undo = undoFileExplorer()
  const meanwhile = startOp('meanwhile', undone)
  meanwhile.commit()
  meanwhile.end()
  failing.end()

  await expect(undo).resolves.toBe(false)
  expect(undone).toEqual([])
})

it('waits for the later-started op when an earlier one finishes first', async () => {
  const undone: string[] = []
  const earlier = startOp('earlier', undone)
  const later = startOp('later', undone)
  earlier.commit()
  earlier.end()

  const undo = undoFileExplorer()
  later.commit()
  later.end()

  await expect(undo).resolves.toBe(true)
  expect(undone).toEqual(['later'])
})
