import { cancelPendingEditorLineRevealFrames } from '@/store/slices/editor/focus/editor-focus-reveal'
import { createListenerSet } from '../../../../shared/collections/listener-set'

let latestRequestId = 0
const listeners = createListenerSet<[sourceTurn?: number]>()

export function currentLinkOpenTurn(): number {
  return latestRequestId || ++latestRequestId
}

export function isCurrentLinkOpenTurn(turn: number): boolean {
  return turn === latestRequestId
}

export const subscribeLinkOpenRequests = listeners.subscribe

/** All link surfaces supersede pending opens and line reveals together. */
export function beginLinkOpenRequest(sourceTurn?: number): () => boolean {
  const requestId = ++latestRequestId
  cancelPendingEditorLineRevealFrames()
  listeners.notify(sourceTurn)
  return () => requestId === latestRequestId
}
