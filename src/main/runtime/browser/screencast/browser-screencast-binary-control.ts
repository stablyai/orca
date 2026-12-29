import {
  BrowserScreencastOpcode,
  decodeBrowserScreencastControlMessage
} from '#shared/browser/screencast/browser-screencast-protocol'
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
import {
  applyScreencastLaneFrameBudget,
  startScreencastPageViewportUpdate
} from './browser-screencast-page-lanes'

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
  let confirmedBudget = subscriber.budget
  let viewportUpdateSeq = 0
  let viewportUpdateFailed = false
  let viewportUpdatePending = false
  let pendingPageMutationSeq: number | null = null
  let pendingRequestId: number | undefined
  const emitViewportUpdated = (
    viewport: ActiveBrowserScreencastSubscriber['viewport'],
    requestId?: number
  ): void => {
    subscriber.emit?.({
      type: 'viewportUpdated',
      viewportWidth: viewport.viewportWidth,
      viewportHeight: viewport.viewportHeight,
      deviceScaleFactor: viewport.deviceScaleFactor,
      mobile: viewport.mobile,
      ...(requestId !== undefined ? { requestId } : {})
    })
  }
  const emitViewportUpdateFailed = (error: unknown, fallback: string, requestId?: number): void => {
    const message = error instanceof Error && error.message ? error.message : fallback
    subscriber.emit?.({
      type: 'viewportUpdateFailed',
      message,
      ...(requestId !== undefined ? { requestId } : {})
    })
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
        mobile: message.mobile,
        fitMobileViewport: subscriber.viewport.fitMobileViewport
      })
      const hasViewportSize = hasScreencastViewportSize(nextViewport)
      const isCurrentOwner = active.viewportOwnerSubscriptionId === subscriptionId
      // Check the live guest device-metrics epoch so another writer invalidates the duplicate fast-path.
      const sessionMatchesViewport =
        active.session != null &&
        (active.session.isViewportApplied ? active.session.isViewportApplied(nextViewport) : true)
      const alreadyApplied =
        hasViewportSize &&
        isCurrentOwner &&
        !viewportUpdatePending &&
        !viewportUpdateFailed &&
        sessionMatchesViewport &&
        active.appliedViewport != null &&
        screencastViewportsEqual(active.appliedViewport, nextViewport)
      const repeatingInFlight =
        hasViewportSize &&
        isCurrentOwner &&
        viewportUpdatePending &&
        pendingPageMutationSeq === active.viewportMutationSeq &&
        screencastViewportsEqual(subscriber.viewport, nextViewport)
      if (hasViewportSize) {
        subscriber.viewport = nextViewport
      }
      const previousBudget = subscriber.budget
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
        }
      }
      if (hasViewportSize) {
        if (!active.session) {
          viewportUpdateFailed = true
          emitViewportUpdateFailed(
            null,
            'Browser screencast session is not ready.',
            message.requestId
          )
        } else if (alreadyApplied) {
          emitViewportUpdated(nextViewport, message.requestId)
        } else if (repeatingInFlight) {
          pendingRequestId = message.requestId
        } else {
          viewportUpdateFailed = false
          viewportUpdatePending = true
          pendingRequestId = message.requestId
          const updateSeq = ++viewportUpdateSeq
          const { seq: pageMutationSeq, done } = startScreencastPageViewportUpdate(
            active,
            active.session,
            nextViewport,
            subscriptionId
          )
          pendingPageMutationSeq = pageMutationSeq
          void done.then(
            (landed) => {
              const requestId = pendingRequestId
              if (updateSeq === viewportUpdateSeq) {
                viewportUpdatePending = false
                pendingPageMutationSeq = null
                pendingRequestId = undefined
              }
              if (
                !landed ||
                updateSeq !== viewportUpdateSeq ||
                !active.subscribers.has(subscriptionId) ||
                active.stopping
              ) {
                return
              }
              emitViewportUpdated(nextViewport, requestId)
            },
            (error: unknown) => {
              const requestId = pendingRequestId
              if (updateSeq === viewportUpdateSeq) {
                viewportUpdatePending = false
                pendingPageMutationSeq = null
                pendingRequestId = undefined
              }
              if (
                active.viewportMutationSeq !== pageMutationSeq ||
                updateSeq !== viewportUpdateSeq ||
                !active.subscribers.has(subscriptionId) ||
                active.stopping
              ) {
                return
              }
              viewportUpdateFailed = true
              emitViewportUpdateFailed(error, 'Failed to update browser viewport.', requestId)
            }
          )
        }
      }
      const requestedBudget = subscriber.budget
      if (requestedBudget !== previousBudget) {
        void applyScreencastLaneFrameBudget(active, subscriber.lane).then(
          () => {
            confirmedBudget = requestedBudget
          },
          () => {
            if (subscriber.budget === requestedBudget) {
              subscriber.budget = confirmedBudget
            }
          }
        )
      }
    })
    return true
  } catch {
    // Shared multiplexed connections (e.g. mobile) already own binary frames; fall back cleanly to RPC control.
    return false
  }
}
