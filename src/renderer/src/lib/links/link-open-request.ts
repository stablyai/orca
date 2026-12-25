import { cancelPendingEditorLineRevealFrames } from '@/store/slices/editor/focus/editor-focus-reveal'
import { createListenerSet } from '../../../../shared/collections/listener-set'

let latestRequestId = 0
const listeners = createListenerSet()

export const subscribeLinkOpenRequests = listeners.subscribe

/** All link surfaces supersede pending opens and line reveals together. */
export function beginLinkOpenRequest(): () => boolean {
  const requestId = ++latestRequestId
  cancelPendingEditorLineRevealFrames()
  listeners.notify()
  return () => requestId === latestRequestId
}
