import { cancelPendingEditorLineRevealFrames } from '@/store/slices/editor/focus/editor-focus-reveal'

let latestRequestId = 0
const listeners = new Set<(sourceTurn?: number) => void>()

export function currentLinkOpenTurn(): number {
  return latestRequestId || ++latestRequestId
}

export function isCurrentLinkOpenTurn(turn: number): boolean {
  return turn === latestRequestId
}

export function subscribeLinkOpenRequests(listener: (sourceTurn?: number) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** All link surfaces supersede pending opens and line reveals together. */
export function beginLinkOpenRequest(sourceTurn?: number): () => boolean {
  const requestId = ++latestRequestId
  cancelPendingEditorLineRevealFrames()
  for (const listener of listeners) {
    listener(sourceTurn)
  }
  return () => requestId === latestRequestId
}
