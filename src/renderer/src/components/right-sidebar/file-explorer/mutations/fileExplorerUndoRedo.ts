/** Keep exact mutation paths/content in memory; OS trash restore has no portable API here. */
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { FileWriteRefusedError } from '../../../../../../shared/file-write/file-write-disk-precondition'

const MAX_STEPS = 50

type ExplorerOp = {
  undo: () => Promise<void>
  redo: () => Promise<void>
}

// A Trash reply can arrive after a later move. Order by write, drop by completion.
type RecordedOp = ExplorerOp & { sequence: number; completed: number }

type PendingMove = {
  worktreeId: string | null
  source: string
  destination: string
  sequence: number
  before: number
  completed: number
  finished: PromiseWithResolvers<boolean>
}

type DeleteMark = { sequence: number; moves: Set<PendingMove> }
const moving = new Set<PendingMove>()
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

// Consuming an occupied target can let a pending rename succeed. Never delay a write to order Undo.
function pendingMoveTo(path: string, context: RuntimeFileOperationArgs) {
  if (!moving.size) {
    return
  }
  const target = normalizeRuntimePathForComparison(path)
  const incoming = [...moving].filter(
    (move) =>
      move.worktreeId === (context.worktreeId ?? null) &&
      normalizeRuntimePathForComparison(move.destination) === target
  )
  if (!incoming.length) {
    return
  }
  const stat = (file: string) => statRuntimePath(context, file).catch(() => null)
  const sources = incoming.map((move) => stat(move.source))
  return async () => {
    for (const [index, move] of incoming.entries()) {
      const source = await sources[index]
      if (!source || !(await move.finished.promise) || move.completed <= clearedFrom) {
        continue
      }
      // The source was still in place at dispatch. Check that the incoming file now occupies the target.
      const current = await stat(path)
      if (
        current &&
        current.isDirectory === source.isDirectory &&
        current.size === source.size &&
        current.mtime === source.mtime
      ) {
        return move.before
      }
    }
    return undefined
  }
}

function usesMoveTarget(path: string, move: PendingMove): boolean {
  return isPathInsideOrEqual(move.destination, path) || isPathInsideOrEqual(path, move.destination)
}

// A watcher can expose a moved path before the rename reply arrives.
function notePendingMoves(
  path: string,
  kind: 'source' | 'destination',
  worktreeId: string | null,
  affected?: Set<PendingMove>
): void {
  for (const move of moving) {
    if (move.worktreeId !== worktreeId) {
      continue
    }
    const followsMove =
      kind === 'source'
        ? usesMoveTarget(path, move)
        : isPathInsideOrEqual(move.destination, path) ||
          normalizeRuntimePathForComparison(move.source) === normalizeRuntimePathForComparison(path)
    if (followsMove) {
      affected?.add(move)
      if (!move.sequence) {
        move.before = ++lastSequence
        move.sequence = ++lastSequence
      }
    }
  }
}

export function beginFileExplorerMove(
  source: string,
  destination: string,
  worktreeId: string | null = null
) {
  const start = lastSequence
  const move: PendingMove = {
    worktreeId,
    source,
    destination,
    sequence: 0,
    before: 0,
    completed: 0,
    finished: Promise.withResolvers<boolean>()
  }
  let order: (() => Promise<number | undefined>) | undefined
  return {
    beginRename: (context?: RuntimeFileOperationArgs) => {
      if (start >= clearedFrom) {
        order = context && pendingMoveTo(source, context)
        notePendingMoves(source, 'source', worktreeId)
        notePendingMoves(destination, 'destination', worktreeId)
        moving.add(move)
      }
      return (success = true) => {
        if (moving.delete(move)) {
          move.completed = ++lastSequence
          move.sequence ||= move.completed
        }
        move.finished.resolve(success)
      }
    },
    commit: async (op: ExplorerOp) => {
      const earlier = order ? await order() : undefined
      if (earlier !== undefined) {
        move.sequence = earlier
      }
      record(Object.assign(move, op))
    }
  }
}

/** Stamp the request before dispatch, since a Trash reply can arrive after a later rename. */
export function getFileExplorerHistoryMark(started = lastSequence): number {
  return started < clearedFrom ? started : ++lastSequence
}

export function markFileExplorerDeletion(
  roots: readonly { path: string }[],
  worktreeId: string | null = null
): DeleteMark {
  const moves = new Set<PendingMove>()
  for (const { path } of roots) {
    notePendingMoves(path, 'source', worktreeId, moves)
  }
  return { sequence: getFileExplorerHistoryMark(), moves }
}

export function beginFileExplorerDelete(
  mark: DeleteMark,
  path: string,
  context: RuntimeFileOperationArgs
) {
  const incoming = pendingMoveTo(path, context)
  notePendingMoves(path, 'source', context.worktreeId ?? null, mark.moves)
  const sequence = getFileExplorerHistoryMark(mark.sequence)
  return async (op?: ExplorerOp) => {
    const completed = ++lastSequence
    const earlier = incoming ? await incoming() : undefined
    if (sequence < clearedFrom) {
      return
    }
    if (op) {
      record({ ...op, sequence: earlier ?? sequence, completed })
      return
    }
    for (const move of mark.moves) {
      if (move.before !== earlier && usesMoveTarget(path, move)) {
        moving.delete(move)
        move.completed = 0
      }
    }
    dropFileExplorerHistoryThrough(mark.sequence)
  }
}

export function markFileExplorerCreation(path: string, worktreeId: string | null = null): number {
  notePendingMoves(path, 'destination', worktreeId)
  return getFileExplorerHistoryMark()
}

export function commitFileExplorerOp(sequence: number, op: ExplorerOp): void {
  if (sequence >= clearedFrom) {
    record({ ...op, sequence, completed: ++lastSequence })
  }
}

function record(op: RecordedOp): void {
  if (op.completed > historyFloor) {
    clearFuture(op.sequence)
    restoreToPast(op)
  }
}

// Undo must not step past an irreversible change into ops committed at or before its action's mark.
export function dropFileExplorerHistoryThrough(mark: number): void {
  historyFloor = Math.max(historyFloor, mark)
  past.splice(0, past.length, ...past.filter((op) => op.completed > historyFloor))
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
  if (op.completed <= historyFloor) {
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
