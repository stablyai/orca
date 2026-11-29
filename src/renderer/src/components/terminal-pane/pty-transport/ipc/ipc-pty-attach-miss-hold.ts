import type { PtyTransport } from '../pty-transport-types'

type PtyConnectOptions = Parameters<PtyTransport['connect']>[0]

/**
 * Watches main's answer to an attach-only connect. After a miss main binds later (a wake, a start
 * still under way, a held terminal), main reattaches this same transport, so keys held before it
 * wait for that reattach instead of being dropped. A failed or exited start gets no reattach.
 */
export function watchAttachMiss(options: PtyConnectOptions): {
  options: PtyConnectOptions
  awaitsReattach: () => boolean
} {
  const attachPane = options.attachPane
  let awaitsReattach = false
  return {
    options: attachPane
      ? {
          ...options,
          attachPane: {
            onReply: (reply) => {
              awaitsReattach = !['attached', 'failed', 'exited'].includes(reply.state)
              attachPane.onReply(reply)
            }
          }
        }
      : options,
    awaitsReattach: () => awaitsReattach
  }
}
