import type { AgentSessionModPaneEvent } from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

const RECONNECT_BASE_MS = 250
const RECONNECT_MAX_MS = 30_000

const EVENT_TYPES: ReadonlySet<unknown> = new Set<AgentSessionModPaneEvent['type']>([
  'roster',
  'invalidate',
  'chrome',
  'placed',
  'toast',
  'ask',
  'ask-ended'
])

function isFrame(value: unknown): value is { type: unknown } {
  return typeof value === 'object' && value !== null && 'type' in value
}

function isModEvent(value: { type: unknown }): value is AgentSessionModPaneEvent {
  return EVENT_TYPES.has(value.type)
}

/** Whether a phone may never read this stream on this connection. */
function refusesPhones(frame: object): boolean {
  const error = 'error' in frame && typeof frame.error === 'object' ? frame.error : null
  const code = error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
  const source = 'message' in frame ? frame : error
  const message =
    source && 'message' in source && typeof source.message === 'string' ? source.message : undefined
  return isMobileMethodUnavailableError(code, message)
}

/** A chat's mod events. A stream that ends or fails is opened again, backing off while it keeps
 *  failing. `onOpened` runs at the first roster of each stream and connection: the host replays no
 *  redraws, so what was drawn before is asked for again then. Returns the stop. */
export function openMobileModStream(
  client: Pick<RpcClient, 'getState' | 'onStateChange' | 'subscribe'>,
  params: { sessionId: string; reader: string },
  handlers: { onEvent: (event: AgentSessionModPaneEvent) => void; onOpened: () => void }
): () => void {
  let state: 'closed' | 'open' | 'refused' | 'stopped' = 'closed'
  let opened = false
  let failures = 0
  let generation = 0
  let retry: ReturnType<typeof setTimeout> | null = null
  let dispose = (): void => {}

  const release = (next: typeof state): void => {
    state = next
    generation += 1
    if (retry) {
      clearTimeout(retry)
      retry = null
    }
    const ending = dispose
    dispose = () => {}
    ending()
  }
  const lose = (refused: boolean): void => {
    release(refused ? 'refused' : 'closed')
    if (!refused) {
      retry = setTimeout(
        () => {
          retry = null
          open()
        },
        Math.min(RECONNECT_BASE_MS * 2 ** failures, RECONNECT_MAX_MS)
      )
      failures += 1
    }
  }
  const onFrame = (frame: unknown): void => {
    if (!isFrame(frame)) {
      return
    }
    if (frame.type === 'end' || frame.type === 'error') {
      lose(frame.type === 'error' && refusesPhones(frame))
    } else if (isModEvent(frame)) {
      if (frame.type === 'roster' && !opened) {
        opened = true
        failures = 0
        handlers.onOpened()
      }
      handlers.onEvent(frame)
    }
  }
  const open = (): void => {
    // While the link is down, the next connection opens it.
    if (state !== 'closed' || client.getState() !== 'connected') {
      return
    }
    state = 'open'
    opened = false
    const candidate = ++generation
    const close = client.subscribe('agentSession.subscribeModPanes', params, (frame) => {
      if (candidate === generation) {
        onFrame(frame)
      }
    })
    // A stream that ended inside `subscribe` is released at once.
    if (candidate === generation) {
      dispose = close
    } else {
      close()
    }
  }
  const stopWatching = client.onStateChange((connection) => {
    // The client replays an open stream by itself; its next roster is a new start.
    opened = false
    if (connection === 'connected') {
      if (retry) {
        clearTimeout(retry)
        retry = null
      }
      open()
    } else if (state === 'refused') {
      state = 'closed'
    }
  })
  open()
  return () => {
    stopWatching()
    release('stopped')
  }
}
