type Request = { run: () => Promise<void>; failed: () => void }
const pending = new WeakMap<object, Map<string, Request>>()

export function queueChatMove(store: object, sessionId: string, request: Request): void {
  const moves = pending.get(store) ?? new Map<string, Request>()
  moves.set(sessionId, request)
  pending.set(store, moves)
}

export function cancelChatMove(store: object, sessionId: string): void {
  pending.get(store)?.delete(sessionId)
}

// Rest notifications can repeat, including while the move itself closes the old tab.
export function runPendingChatMove(store: object, sessionId: string): void {
  const moves = pending.get(store)
  const move = moves?.get(sessionId)
  if (move && moves?.delete(sessionId)) {
    void Promise.resolve().then(move.run).catch(move.failed)
  }
}
