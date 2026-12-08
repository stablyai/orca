import { setTimeout as delay } from 'node:timers/promises'
import type { FeishuInboundMessage } from './feishu-message'
import type { FeishuTransport } from './feishu-transport'

type ListenHandlers = {
  connecting: () => void
  ready: () => void
  retrying: () => void
  failure: (error: unknown) => void
  message: (api: FeishuTransport, message: FeishuInboundMessage) => Promise<void>
}

/** Keeps the event stream open, backing off after a transport closes or fails. */
export async function listenFeishuTransport(
  transport: Promise<FeishuTransport>,
  signal: AbortSignal,
  handlers: ListenHandlers
): Promise<void> {
  let backoff = 1000
  while (!signal.aborted) {
    let error: unknown
    try {
      const api = await transport
      handlers.connecting()
      await api.listen(
        () => {
          if (!signal.aborted) {
            handlers.ready()
            backoff = 1000
          }
        },
        () => {
          if (!signal.aborted) {
            handlers.retrying()
          }
        },
        (message) => handlers.message(api, message)
      )
    } catch (cause) {
      error = cause
    }
    if (signal.aborted) {
      break
    }
    handlers.failure(error)
    await delay(backoff, undefined, { signal }).catch(() => {})
    backoff = Math.min(backoff * 2, 30_000)
  }
  // A stop can abort before the loop starts, leaving an unawaited transport rejection.
  await transport.catch(() => {})
}
