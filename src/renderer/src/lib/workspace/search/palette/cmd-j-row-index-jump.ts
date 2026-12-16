type CmdJRowIndexJumpListener = (index: number) => void

export type ColdCmdJInputSnapshot = {
  query: string
  selectionStart: number
  selectionEnd: number
  enteredBotScope: boolean
}

export type ColdCmdJKeyGesture = {
  key: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

const MAX_EARLY_GESTURES = 16

const listeners = new Set<CmdJRowIndexJumpListener>()
// Scoped strictly to an active cold-load fallback session so filtering unsubscribes never buffer stale digits.
let loadingBufferDepth = 0
let loadingHandoffPending = false
let loadingHasQueryOrScope = false
let pendingEarlyGestures: ColdCmdJKeyGesture[] = []
let pendingIndex: number | null = null
let pendingColdInput: ColdCmdJInputSnapshot | null = null
let pendingPreviousFocusElement: HTMLElement | null = null

export function beginCmdJLoadingSession(hasInitialQuery = false): () => void {
  loadingBufferDepth += 1
  loadingHandoffPending = true
  loadingHasQueryOrScope = hasInitialQuery
  let ended = false
  return () => {
    if (ended) {
      return
    }
    ended = true
    loadingBufferDepth = Math.max(0, loadingBufferDepth - 1)
  }
}

export function isCmdJLoadingHandoffPending(): boolean {
  return loadingBufferDepth > 0 || loadingHandoffPending
}

export function enqueuePendingCmdJEarlyGesture(gesture: ColdCmdJKeyGesture): void {
  if (pendingEarlyGestures.length >= MAX_EARLY_GESTURES) {
    pendingEarlyGestures.shift()
  }
  pendingEarlyGestures.push(gesture)
}

export function peekPendingCmdJEarlyGestures(): readonly ColdCmdJKeyGesture[] {
  return pendingEarlyGestures
}

export function takePendingCmdJEarlyGestures(): ColdCmdJKeyGesture[] {
  if (pendingEarlyGestures.length === 0) {
    return []
  }
  const taken = pendingEarlyGestures
  pendingEarlyGestures = []
  return taken
}

export function capturePendingCmdJPreviousFocus(element: HTMLElement | null): void {
  if (pendingPreviousFocusElement === null && element !== null) {
    pendingPreviousFocusElement = element
  }
}

export function peekPendingCmdJPreviousFocus(): HTMLElement | null {
  return pendingPreviousFocusElement
}

export function clearPendingCmdJPreviousFocus(): void {
  pendingPreviousFocusElement = null
}

export function hasPendingCmdJRowIndexJump(): boolean {
  return pendingIndex !== null
}

export function setPendingCmdJLoadingInput(snapshot: ColdCmdJInputSnapshot): void {
  const queryOrScopeChanged =
    pendingColdInput === null
      ? snapshot.query.length > 0 || snapshot.enteredBotScope
      : pendingColdInput.query !== snapshot.query ||
        pendingColdInput.enteredBotScope !== snapshot.enteredBotScope
  pendingColdInput = snapshot
  loadingHasQueryOrScope = snapshot.query.length > 0 || snapshot.enteredBotScope
  // Any query or scope edit invalidates prior recent-tab digit shortcuts and pre-edit navigation/Enter gestures.
  pendingIndex = null
  if (queryOrScopeChanged) {
    pendingEarlyGestures = []
  }
}

/** Non-destructive read safe for React render phases; clear only after commit or dismissal. */
export function peekPendingCmdJLoadingInput(): ColdCmdJInputSnapshot | null {
  return pendingColdInput
}

export function clearPendingCmdJLoadingInput(): void {
  pendingColdInput = null
  loadingHandoffPending = false
  loadingHasQueryOrScope = false
}

export function clearPendingCmdJRowIndexJump(): void {
  pendingIndex = null
}

export function clearPendingCmdJLoadingState(): void {
  pendingIndex = null
  pendingColdInput = null
  pendingEarlyGestures = []
  loadingHandoffPending = false
  loadingHasQueryOrScope = false
  pendingPreviousFocusElement = null
}

/** While Cmd+J is open, route digit IPC to its rows and swallow out-of-range indexes so shortcuts cannot switch workspaces behind the overlay. */
export function subscribeCmdJRowIndexJump(listener: CmdJRowIndexJumpListener): () => void {
  listeners.add(listener)
  if (pendingIndex !== null) {
    const queued = pendingIndex
    pendingIndex = null
    listener(queued)
  }
  return () => {
    listeners.delete(listener)
  }
}

export function emitCmdJRowIndexJump(index: number): void {
  if (listeners.size === 0) {
    if (loadingBufferDepth > 0 && !loadingHasQueryOrScope) {
      pendingIndex = index
    }
    return
  }
  for (const listener of listeners) {
    listener(index)
  }
}
