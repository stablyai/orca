import type { AgentSessionModPaneEvent } from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'

const RECONNECT_BASE_MS = 250
const RECONNECT_MAX_MS = 30_000

function isModPaneEvent(value: unknown): value is AgentSessionModPaneEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    (value.type === 'roster' ||
      value.type === 'invalidate' ||
      value.type === 'chrome' ||
      value.type === 'toast' ||
      value.type === 'placed' ||
      value.type === 'ask' ||
      value.type === 'ask-ended')
  )
}

function isStreamEnd(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'end'
}

/**
 * A chat's pane events from its host. A stream that ends, fails or never opens is opened again,
 * backing off while it keeps failing. `onOpened` runs at each stream's first roster: the host
 * replays no redraws, so a reader that was away draws its panes again then. Returns the stop.
 */
export function openNativeChatModPaneStream(
  host: RuntimeClientTarget,
  { sessionId, reader }: { sessionId: string; reader: string },
  handlers: { onEvent: (event: AgentSessionModPaneEvent) => void; onOpened: () => void }
): () => void {
  let stopped = false
  let generation = 0
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | null = null
  let unsubscribe = (): void => {}
  let open = (): void => {}
  const lose = (candidate: number, error?: unknown): void => {
    if (stopped || candidate !== generation || retry) {
      return
    }
    if (error !== undefined) {
      console.warn('[mod-panes] subscription failed', error)
    }
    // Late frames of the lost stream no longer count.
    generation += 1
    unsubscribe()
    unsubscribe = () => {}
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** failures, RECONNECT_MAX_MS)
    failures += 1
    retry = setTimeout(() => {
      retry = null
      open()
    }, delay)
  }
  open = (): void => {
    const candidate = ++generation
    let opened = false
    void subscribeRuntimeRpc(
      host,
      'agentSession.subscribeModPanes',
      { sessionId, reader },
      {
        onEvent: (event) => {
          if (stopped || candidate !== generation) {
            return
          }
          if (isStreamEnd(event)) {
            lose(candidate)
            return
          }
          if (!isModPaneEvent(event)) {
            return
          }
          if (event.type === 'roster' && !opened) {
            opened = true
            failures = 0
            handlers.onOpened()
          }
          handlers.onEvent(event)
        },
        onError: (error) => lose(candidate, error),
        onClose: () => lose(candidate)
      }
    ).then(
      (subscription) => {
        if (stopped || candidate !== generation) {
          subscription.unsubscribe()
        } else {
          unsubscribe = subscription.unsubscribe
        }
      },
      (error: unknown) => lose(candidate, error)
    )
  }
  open()
  return () => {
    stopped = true
    if (retry) {
      clearTimeout(retry)
    }
    unsubscribe()
  }
}
