/** Keep exact mutation paths/content in memory; OS trash restore has no portable API here. */
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { FileWriteRefusedError } from '../../../../../../shared/file-write/file-write-disk-precondition'

const MAX_STEPS = 50

type ExplorerOp = {
  undo: () => Promise<void>
  redo: () => Promise<void>
}

type RecordedOp = ExplorerOp & { sequence: number }

const moving = new Set<{ source: string; destination: string; sequence: number }>()
const past: RecordedOp[] = []
const future: RecordedOp[] = []
let lastSequence = 0
// Ops at or below this sequence were dropped or cleared, so a replay must not write them back.
let historyFloor = 0
// Marks below this were taken before history was last cleared, when the explorer showed another root.
let clearedFrom = 0
let replaying = false
// The in-flight op's claim on Redo; anything that clears Redo also revokes it.
let redoClaim: RecordedOp | null = null

function trimHistory(): void {
  if (past.length + future.length > MAX_STEPS) {
    past.shift()
  }
}

function clearFuture(through = lastSequence): void {
  // Undo of a newer edit can finish before a move's layout reply.
  future.splice(0, future.length, ...future.filter((op) => op.sequence > through))
  if (redoClaim && redoClaim.sequence <= through) {
    redoClaim = null
  }
}

// A watcher can expose a moved path before the rename reply arrives.
function notePendingMoves(path: string, kind: 'source' | 'destination'): void {
  for (const move of moving) {
    if (move.sequence) {
      continue
    }
    const followsMove =
      isPathInsideOrEqual(move.destination, path) ||
      (kind === 'source'
        ? isPathInsideOrEqual(path, move.destination)
        : normalizeRuntimePathForComparison(move.source) ===
          normalizeRuntimePathForComparison(path))
    if (followsMove) {
      move.sequence = ++lastSequence
    }
  }
}

export function beginFileExplorerMove(source: string, destination: string) {
  const start = lastSequence
  const move = { source, destination, sequence: 0 }
  return {
    beginRename: () => {
      if (start >= clearedFrom) {
        notePendingMoves(source, 'source')
        notePendingMoves(destination, 'destination')
        moving.add(move)
      }
      return () => {
        if (moving.delete(move) && !move.sequence) {
          move.sequence = ++lastSequence
        }
      }
    },
    commit: (op: ExplorerOp) => commitFileExplorerOp(move.sequence, op)
  }
}

/** Stamp the request before dispatch, since a Trash reply can arrive after a later rename. */
export function getFileExplorerHistoryMark(started = lastSequence): number {
  return started < clearedFrom ? started : ++lastSequence
}

export function markFileExplorerDeletion(roots: readonly { path: string }[]): number {
  for (const { path } of roots) {
    notePendingMoves(path, 'source')
  }
  return getFileExplorerHistoryMark()
}

export function markFileExplorerCreation(path: string): number {
  notePendingMoves(path, 'destination')
  return getFileExplorerHistoryMark()
}

export function commitFileExplorerOp(sequence: number, op: ExplorerOp): void {
  if (sequence <= historyFloor) {
    return
  }
  clearFuture(sequence)
  restoreToPast({ ...op, sequence })
}

// Undo must not step past an irreversible change into ops committed at or before its action's mark.
export function dropFileExplorerHistoryThrough(mark: number): void {
  historyFloor = Math.max(historyFloor, mark)
  past.splice(0, past.length, ...past.filter((op) => op.sequence > historyFloor))
  clearFuture()
}

export function clearFileExplorerUndoHistory(): void {
  // Advance the mark so ops started before the clear are told apart from ops started after it.
  lastSequence += 1
  moving.clear()
  clearedFrom = lastSequence
  dropFileExplorerHistoryThrough(lastSequence)
}

// A delayed response can arrive during a replay.
function restoreToPast(op: RecordedOp): void {
  if (op.sequence <= historyFloor) {
    return
  }
  const firstNewer = past.findIndex((entry) => entry.sequence > op.sequence)
  past.splice(firstNewer === -1 ? past.length : firstNewer, 0, op)
  trimHistory()
}

function restoreToFuture(op: RecordedOp): void {
  if (redoClaim === op) {
    future.push(op)
    trimHistory()
  }
}

async function replay(direction: keyof ExplorerOp): Promise<boolean> {
  if (replaying) {
    return false
  }
  const undoing = direction === 'undo'
  const op = (undoing ? past : future).pop()
  if (!op) {
    return false
  }
  replaying = true
  redoClaim = op
  try {
    await op[direction]()
    if (undoing) {
      restoreToFuture(op)
    } else {
      restoreToPast(op)
    }
    return true
  } catch (error) {
    // Only a refusal guarantees no write, so only a refused operation can return to its stack.
    if (error instanceof FileWriteRefusedError) {
      if (undoing) {
        restoreToPast(op)
      } else {
        restoreToFuture(op)
      }
    }
    throw error
  } finally {
    replaying = false
    redoClaim = null
  }
}

export function undoFileExplorer(): Promise<boolean> {
  return replay('undo')
}

export function redoFileExplorer(): Promise<boolean> {
  return replay('redo')
}

export function fileExplorerHasUndo(): boolean {
  return past.length > 0
}

export function fileExplorerHasRedo(): boolean {
  return future.length > 0
}
