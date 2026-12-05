import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { PtyTransport } from '../pty-transport-types'

type PtyConnectOptions = Parameters<PtyTransport['connect']>[0]

/**
 * Watches main's answer to an attach-only connect. After a slept pane (main wakes it) or one main has
 * not started yet, main reattaches this same transport to the terminal it starts, so keys held before
 * it wait for that reattach. Any other miss drops them: that terminal is not the one typed into (#10065).
 */
export function watchAttachMiss(options: PtyConnectOptions): {
  options: PtyConnectOptions
  awaitsReattach: () => boolean
} {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { options, awaitsReattach: () => false }
  }
  const attachPane = options.attachPane
  let awaitsReattach = false
  return {
    options: attachPane
      ? {
          ...options,
          attachPane: {
            onReply: (reply) => {
              awaitsReattach = reply.state === 'sleeping' || reply.state === 'unstarted'
              attachPane.onReply(reply)
            }
          }
        }
      : options,
    awaitsReattach: () => awaitsReattach
  }
}
