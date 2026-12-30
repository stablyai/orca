import type { RuntimeClientEventStreamMessage } from '../../../src/shared/remote-runtime/session-graph/runtime-client-events'
import {
  subscribeSharedClientEvents,
  type SharedClientEventsClient
} from './connection/shared-client-events'

export type RuntimeClientEventHandlers = {
  /** Every ready; `replayed` once the stream reconnected, when changes in between sent no event. */
  onReady: (replayed: boolean) => void
  onLost?: () => void
  onEvent: (event: Exclude<RuntimeClientEventStreamMessage, { type: 'ready' | 'end' }>) => void
}

/** The host's change events, which each reader turns into its own re-reads. Joins the connection's
 *  shared stream: a page holds 32 streams, and one per reader filled them on busy bot chats. */
export function subscribeRuntimeClientEvents(
  client: SharedClientEventsClient,
  handlers: RuntimeClientEventHandlers
): () => void {
  return subscribeSharedClientEvents(client, (event) => {
    if (event.type === 'ready') {
      handlers.onReady('replayed' in event && event.replayed === true)
      return
    }
    if (event.type === 'end' || event.type === 'error') {
      handlers.onLost?.()
      return
    }
    handlers.onEvent(event)
  })
}
