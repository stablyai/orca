import { withDocumentSavesOnly } from './document-viewer-visibility'
import type {
  StructuredAgentSessionReadEffects,
  StructuredAgentSessionReplyTextInterest
} from './structured-agent-session-read-owner-contract'

/** Tracks reply-text visibility and focus-refresh listeners across a read owner's active views. */
export function createReadOwnerReplyTextInterest(
  sessionId: string,
  activations: ReadonlyMap<symbol, StructuredAgentSessionReadEffects>
): {
  replyText: StructuredAgentSessionReplyTextInterest
  shown: () => boolean
  noteReaders: (before: boolean) => void
  notifyRefresh: () => void
  clear: () => void
} {
  const listeners = new Set<() => void>()
  const refreshListeners = new Set<() => void>()
  const shown = (): boolean =>
    [...activations.values()].some((effects) => effects.showsReplyText === true)
  const watch = (set: Set<() => void>) => (fn: () => void) => {
    set.add(fn)
    return () => set.delete(fn)
  }
  const replyText = withDocumentSavesOnly(sessionId, {
    shown,
    subscribe: watch(listeners),
    subscribeRefresh: watch(refreshListeners)
  })
  return {
    replyText,
    shown,
    noteReaders: (before: boolean) => {
      if (shown() !== before) {
        listeners.forEach((changed) => changed())
      }
    },
    notifyRefresh: () => {
      refreshListeners.forEach((refresh) => refresh())
    },
    clear: () => {
      listeners.clear()
      refreshListeners.clear()
    }
  }
}
