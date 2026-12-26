import { readBrowserScreencastFrameSeq } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import type { ActiveBrowserScreencastSubscriber } from './browser-screencast-contracts'
import { recordScreencastSubscriberSend } from './browser-screencast-ghost-subscriber-eviction'
import {
  sendRemoteBrowserScreencastFrame,
  type ScreencastFrameSendOutcome
} from './remote-browser-screencast-frame-admission'

// Retry held frames at ~60 Hz once socket backpressure or credit clears.
export const SCREENCAST_PENDING_FRAME_RETRY_MS = 16

/** Retry the newest rejected frame: an idle page may never produce another to replace it. */
export function deliverScreencastSubscriberFrame(
  subscriber: ActiveBrowserScreencastSubscriber,
  bytes: Uint8Array<ArrayBufferLike>
): void {
  if (dropWithheldFrame(subscriber, bytes)) {
    return
  }
  // Held for credit, not refused: the viewer's ack or the stall probe sends the newest held frame.
  if (subscriber.frameCredit && !subscriber.frameCredit.credit.canSend()) {
    subscriber.pendingFrame = bytes
    return
  }
  const outcome = sendSubscriberFrame(subscriber, bytes)
  const retry = outcome === 'backlogged' || outcome === 'refused'
  subscriber.pendingFrame = retry ? bytes : null
  // Backlog proves an active socket, not a ghost; an oversize drop says nothing about the socket.
  if (outcome === 'handled' || outcome === 'refused') {
    subscriber.delivery = recordScreencastSubscriberSend(subscriber.delivery, outcome === 'handled')
  }
  if (retry) {
    schedulePendingFrameRetry(subscriber)
  } else if (subscriber.pendingFrameRetry) {
    clearTimeout(subscriber.pendingFrameRetry)
    subscriber.pendingFrameRetry = null
  }
}

/** Credit opened up: send the held frame now instead of on the next produced one. */
export function flushCreditedScreencastFrame(subscriber: ActiveBrowserScreencastSubscriber): void {
  if (subscriber.pendingFrameRetry) {
    return
  }
  retryPendingFrame(subscriber)
}

export function cancelScreencastSubscriberFrameRetry(
  subscriber: ActiveBrowserScreencastSubscriber
): void {
  if (subscriber.pendingFrameRetry) {
    clearTimeout(subscriber.pendingFrameRetry)
    subscriber.pendingFrameRetry = null
  }
  subscriber.pendingFrame = null
  subscriber.frameCredit?.release()
  subscriber.frameCredit = null
  subscriber.stopViewerEvents?.()
  subscriber.stopViewerEvents = null
  subscriber.stopBinaryControl?.()
  subscriber.stopBinaryControl = null
}

function sendSubscriberFrame(
  subscriber: ActiveBrowserScreencastSubscriber,
  bytes: Uint8Array<ArrayBufferLike>
): ScreencastFrameSendOutcome {
  const outcome = sendRemoteBrowserScreencastFrame(subscriber.sendBinary, bytes)
  if (outcome === 'handled' && subscriber.frameCredit) {
    const seq = readBrowserScreencastFrameSeq(bytes)
    if (seq !== null) {
      subscriber.frameCredit.credit.recordSent(seq)
    }
  }
  return outcome
}

/**
 * Dropped, not held: a frame drawn while a filled password blocks the page must never reach an
 * agent, not even after the page moves on. After a block, frames wait for one captured after it.
 */
function dropWithheldFrame(
  subscriber: ActiveBrowserScreencastSubscriber,
  bytes: Uint8Array<ArrayBufferLike> | null
): boolean {
  if (!bytes || !subscriber.withholdFrames?.(bytes)) {
    return false
  }
  subscriber.pendingFrame = null
  return true
}

function retryPendingFrame(subscriber: ActiveBrowserScreencastSubscriber): void {
  if (dropWithheldFrame(subscriber, subscriber.pendingFrame)) {
    return
  }
  const bytes = subscriber.pendingFrame
  if (!bytes || (subscriber.frameCredit && !subscriber.frameCredit.credit.canSend())) {
    return
  }
  const outcome = sendSubscriberFrame(subscriber, bytes)
  if (outcome === 'backlogged' || outcome === 'refused') {
    schedulePendingFrameRetry(subscriber)
    return
  }
  subscriber.pendingFrame = null
  // Count ghost refusals only on produced frames, never retries.
  if (outcome === 'handled') {
    subscriber.delivery = recordScreencastSubscriberSend(subscriber.delivery, true)
  }
}

function schedulePendingFrameRetry(subscriber: ActiveBrowserScreencastSubscriber): void {
  if (subscriber.pendingFrameRetry) {
    return
  }
  subscriber.pendingFrameRetry = setTimeout(() => {
    subscriber.pendingFrameRetry = null
    retryPendingFrame(subscriber)
  }, SCREENCAST_PENDING_FRAME_RETRY_MS)
}
