/** Keep exact mutation paths/content in memory; OS trash restore has no portable API here. */
import { FileWriteRefusedError } from '../../../../../shared/file-write/file-write-disk-precondition'

const MAX_STEPS = 50

type ExplorerOp = {
  undo: () => Promise<void>
  redo: () => Promise<void>
}

type RecordedOp = ExplorerOp & { sequence: number; started?: StartedFileExplorerOp }

export type StartedFileExplorerOp = {
  startOrder: number
  historyMark: number
  recorded: boolean
  ended: Promise<void>
  end: () => void
}

const past: RecordedOp[] = []
const future: RecordedOp[] = []
let committedOpCount = 0
let startedOpCount = 0
// Ops at or below this sequence were dropped or cleared, so a replay must not write them back.
let historyFloor = 0
// Marks below this were taken before history was last cleared, when the explorer showed another root.
let clearedFrom = 0
let replaying = false
// Started and not yet committed or given up, oldest first.
let runningOps: StartedFileExplorerOp[] = []
// The in-flight op's claim on Redo; anything that clears Redo also revokes it.
let redoClaim: RecordedOp | null = null

function insertPast(op: RecordedOp, index = past.length): void {
  past.splice(index, 0, op)
  if (past.length > MAX_STEPS) {
    past.shift()
  }
}

function clearFuture(): void {
  future.length = 0
  redoClaim = null
}

/** `start` is the started op, or the history mark from before the op touched disk. */
export function commitFileExplorerOp(start: number | StartedFileExplorerOp, op: ExplorerOp): void {
  const started = typeof start === 'number' ? undefined : start
  const startMark = typeof start === 'number' ? start : start.historyMark
  if (started) {
    started.recorded = true
  }
  // Why: an op still running when a worktree switch cleared history must not land in the new worktree's Undo.
  if (startMark < clearedFrom) {
    return
  }
  committedOpCount += 1
  insertPast({ ...op, sequence: committedOpCount, started })
  clearFuture()
}

/** Until `end`, Undo waits for this op instead of reversing an older one. */
export function startFileExplorerOp(): StartedFileExplorerOp {
  const { promise, resolve } = Promise.withResolvers<void>()
  startedOpCount += 1
  const op: StartedFileExplorerOp = {
    startOrder: startedOpCount,
    historyMark: committedOpCount,
    recorded: false,
    ended: promise,
    end: () => {
      runningOps = runningOps.filter((running) => running !== op)
      resolve()
    }
  }
  runningOps.push(op)
  return op
}

export function getNewestRunningFileExplorerOp(): StartedFileExplorerOp | null {
  return runningOps.at(-1) ?? null
}

export function getFileExplorerHistoryMark(): number {
  return committedOpCount
}

// Undo must not step past an irreversible change into ops committed at or before its action's mark.
export function dropFileExplorerHistoryThrough(mark: number): void {
  // A late import from a previous root must not clear this root's Redo.
  if (mark < clearedFrom) {
    return
  }
  historyFloor = Math.max(historyFloor, mark)
  past.splice(0, past.length, ...past.filter((op) => op.sequence > historyFloor))
  clearFuture()
}

export function clearFileExplorerUndoHistory(): void {
  // Advance the mark so ops started before the clear are told apart from ops started after it.
  committedOpCount += 1
  clearedFrom = committedOpCount
  runningOps = []
  dropFileExplorerHistoryThrough(committedOpCount)
}

// Edits committed after the replay started stay above the op, so Undo still reaches them first.
function restoreToPast(op: RecordedOp, mark: number): void {
  if (op.sequence <= historyFloor) {
    return
  }
  const firstNewer = past.findIndex((entry) => entry.sequence > mark)
  insertPast(op, firstNewer === -1 ? past.length : firstNewer)
}

function restoreToFuture(op: RecordedOp): void {
  if (redoClaim === op) {
    future.push(op)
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
  const mark = committedOpCount
  replaying = true
  redoClaim = op
  try {
    await op[direction]()
    if (undoing) {
      restoreToFuture(op)
    } else {
      restoreToPast(op, mark)
    }
    return true
  } catch (error) {
    // Only a refusal guarantees no write, so only a refused operation can return to its stack.
    if (error instanceof FileWriteRefusedError) {
      if (undoing) {
        restoreToPast(op, mark)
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

/** Reverses the newest op only if it was committed after `mark`. */
export async function undoFileExplorer(mark = 0): Promise<boolean> {
  const running = runningOps.at(-1)
  if (running && !wasStartedAfter(past.at(-1), running)) {
    await running.ended
    // This press meant the awaited op, so an op the user did since stays.
    return past.at(-1)?.started === running ? replay('undo') : false
  }
  return hasOpAfter(mark) ? replay('undo') : false
}

// Finishing later does not make an op the user's latest one; duplicates and imports have no start to compare.
function wasStartedAfter(op: RecordedOp | undefined, running: StartedFileExplorerOp): boolean {
  if (!op) {
    return false
  }
  return op.started ? op.started.startOrder > running.startOrder : op.sequence > running.historyMark
}

function hasOpAfter(mark: number): boolean {
  const newest = past.at(-1)
  return newest !== undefined && newest.sequence > mark
}

export function redoFileExplorer(): Promise<boolean> {
  return replay('redo')
}

export function fileExplorerHasUndo(mark = 0): boolean {
  return runningOps.length > 0 || hasOpAfter(mark)
}

export function fileExplorerHasRedo(): boolean {
  return future.length > 0
}
