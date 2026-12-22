import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from './native-chat-draft-scope'

const KEY = 'orca:nativeChatPendingPaneMoves:v1'
let pending: Map<string, string> | undefined
let memoryOnly = false

/** Keep only pane addresses, never the draft. A retry or a new renderer can finish the handoff. */
export function pendingPaneDraftMoves(): ReadonlyMap<string, string> {
  return (pending = readMoves())
}

function readMoves(): Map<string, string> {
  if (memoryOnly && pending) {
    return pending
  }
  const moves = new Map<string, string>()
  try {
    const raw = localStorage.getItem(KEY)
    const entries: unknown = raw && JSON.parse(raw)
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (!Array.isArray(entry)) {
          continue
        }
        const [from, to] = entry
        if (typeof from !== 'string' || typeof to !== 'string' || from === to) {
          continue
        }
        const source = parsePaneKey(from)
        if (
          source &&
          source.leafId === parsePaneKey(to)?.leafId &&
          !nativeChatDraftScopeSupportsStagedRemoteUploads(from) &&
          !nativeChatDraftScopeSupportsStagedRemoteUploads(to)
        ) {
          moves.set(from, to)
        }
      }
    }
  } catch {
    // A renderer without local storage can still finish the move in memory.
    return pending ?? moves
  }
  return moves
}

function saveMoves(moves: Map<string, string>): void {
  try {
    if (moves.size) {
      localStorage.setItem(KEY, JSON.stringify([...moves]))
    } else {
      localStorage.removeItem(KEY)
    }
    memoryOnly = false
  } catch {
    // Keep the in-memory addresses until the saved drafts are available.
    memoryOnly = true
  }
}

export function rememberPaneDraftMove(from: string, to: string, awaitingDraft: boolean): void {
  if (!awaitingDraft && !pending?.size) {
    return
  }
  const moves = (pending = readMoves())
  if (moves.has(from) || (!awaitingDraft && ![...moves.values()].includes(from))) {
    return
  }
  moves.delete(to)
  for (const [source, destination] of moves) {
    if (destination === from) {
      moves.set(source, to)
    }
  }
  moves.set(from, to)
  saveMoves(moves)
}

export function forgetPaneDraftMove(source: string): void {
  const target = pending?.get(source)
  if (!target) {
    return
  }
  // Another window can redirect this move while our write is in flight.
  pending = readMoves()
  if (pending.get(source) === target && pending.delete(source)) {
    saveMoves(pending)
  }
}

export function resetPaneDraftMovesForTests(): void {
  pending = undefined
  memoryOnly = false
}
