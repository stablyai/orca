import {
  BrowserScreencastOpcode,
  decodeBrowserScreencastControlMessage
} from '../../../../shared/browser/screencast/browser-screencast-protocol'
import {
  clampInteger,
  hasScreencastViewportSize,
  normalizeScreencastViewport,
  screencastViewportsEqual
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
  let viewportUpdateSeq = 0
  let budgetUpdateSeq = 0
  let viewportUpdateFailed = false
  let viewportUpdatePending = false
  const emitViewportUpdated = (viewport: ActiveBrowserScreencastSubscriber['viewport']): void => {
    subscriber.emit?.({
      type: 'viewportUpdated',
      viewportWidth: viewport.viewportWidth,
      viewportHeight: viewport.viewportHeight,
      deviceScaleFactor: viewport.deviceScaleFactor,
      mobile: viewport.mobile
    })
  }
  const emitControlError = (error: unknown, fallback: string): void => {
    const message = error instanceof Error && error.message ? error.message : fallback
    subscriber.emit?.({ type: 'error', message })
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
      const viewportChanged =
        hasViewportSize &&
        (active.viewportOwnerSubscriptionId !== subscriptionId ||
          !screencastViewportsEqual(subscriber.viewport, nextViewport) ||
          viewportUpdateFailed)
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
      if (hasViewportSize) {
        if (!active.session) {
          viewportUpdateFailed = true
        } else if (!viewportChanged) {
          // A repeat of the in-flight viewport is confirmed (or failed) by that update, not early.
          if (!viewportUpdatePending) {
            emitViewportUpdated(nextViewport)
          }
        } else {
          active.viewportOwnerSubscriptionId = subscriptionId
          viewportUpdateFailed = false
          viewportUpdatePending = true
          const updateSeq = ++viewportUpdateSeq
          void active.session.updateViewport(nextViewport).then(
            () => {
              if (
                updateSeq !== viewportUpdateSeq ||
                !active.subscribers.has(subscriptionId) ||
                active.stopping
              ) {
                return
              }
              viewportUpdatePending = false
              emitViewportUpdated(nextViewport)
            },
            (error: unknown) => {
              if (
                updateSeq !== viewportUpdateSeq ||
                !active.subscribers.has(subscriptionId) ||
                active.stopping
              ) {
                return
              }
              viewportUpdatePending = false
              viewportUpdateFailed = true
              emitControlError(error, 'Failed to update browser viewport.')
            }
          )
        }
      }
      if (budgetChanged) {
        const budgetSeq = ++budgetUpdateSeq
        void applyScreencastLaneFrameBudget(active, subscriber.lane).catch((error: unknown) => {
          if (
            budgetSeq !== budgetUpdateSeq ||
            !active.subscribers.has(subscriptionId) ||
            active.stopping
          ) {
            return
          }
          emitControlError(error, 'Failed to update browser stream budget.')
        })
      }
    })
    return true
  } catch {
    // Shared multiplexed connections (e.g. mobile) already own binary frames; fall back cleanly to RPC control.
    return false
  }
}
