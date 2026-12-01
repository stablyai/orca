import {
  BrowserScreencastOpcode,
  decodeBrowserScreencastControlMessage
} from '../../../../shared/browser/screencast/browser-screencast-protocol'
import {
  clampInteger,
  hasScreencastViewportSize,
  normalizeScreencastViewport
} from './browser-screencast-budget'
import type {
  ActiveBrowserScreencastPage,
  ActiveBrowserScreencastSubscriber
} from './browser-screencast-contracts'
import { applyScreencastLaneFrameBudget } from './browser-screencast-page-lanes'

/** Opt-in binary control channel (`Ack`, `UpdateViewport`) for dedicated screencast sockets. */
export function attachScreencastBinaryControl(args: {
  active: ActiveBrowserScreencastPage
  subscriptionId: string
  subscriber: ActiveBrowserScreencastSubscriber
  registerBinaryMessageHandler?: (handler: (bytes: Uint8Array) => void) => () => void
}): boolean {
  const { active, subscriptionId, subscriber, registerBinaryMessageHandler } = args
  if (!registerBinaryMessageHandler) {
    return false
  }
  try {
    subscriber.stopBinaryControl = registerBinaryMessageHandler((bytes) => {
      const message = decodeBrowserScreencastControlMessage(bytes)
      if (!message || !active.subscribers.has(subscriptionId) || active.stopping) {
        return
      }
      if (message.opcode === BrowserScreencastOpcode.Ack) {
        subscriber.frameCredit?.credit.acknowledge(message.seq)
        return
      }
      if (message.opcode !== BrowserScreencastOpcode.UpdateViewport) {
        return
      }
      const nextViewport = normalizeScreencastViewport({
        viewportWidth: message.viewportWidth,
        viewportHeight: message.viewportHeight,
        deviceScaleFactor: message.deviceScaleFactor,
        mobile: message.mobile
      })
      const hasViewportSize = hasScreencastViewportSize(nextViewport)
      if (hasViewportSize) {
        subscriber.viewport = nextViewport
      }
      let budgetChanged = false
      if (message.maxWidth !== undefined || message.maxHeight !== undefined) {
        const nextMaxWidth = clampInteger(message.maxWidth, 320, 3840, subscriber.budget.maxWidth)
        const nextMaxHeight = clampInteger(
          message.maxHeight,
          240,
          2160,
          subscriber.budget.maxHeight
        )
        if (
          nextMaxWidth !== subscriber.budget.maxWidth ||
          nextMaxHeight !== subscriber.budget.maxHeight
        ) {
          subscriber.budget = {
            ...subscriber.budget,
            maxWidth: nextMaxWidth,
            maxHeight: nextMaxHeight
          }
          budgetChanged = true
        }
      }
      if (hasViewportSize && active.session) {
        active.viewportOwnerSubscriptionId = subscriptionId
        void active.session.updateViewport(nextViewport).catch(() => {})
      }
      if (budgetChanged) {
        void applyScreencastLaneFrameBudget(active, subscriber.lane).catch(() => {})
      }
    })
    return true
  } catch {
    // Shared multiplexed connections (e.g. mobile) already own binary frames; fall back cleanly to RPC control.
    return false
  }
}
