import type { BrowserScreencastResult } from '#shared/browser/runtime/runtime-browser-contracts'
import type { BrowserScreencastStartResult } from './browser-screencast-contracts'
import { registerBrowserScreencastFrameCredit } from './browser-screencast-frame-credit'
import { SCREENCAST_PENDING_FRAME_RETRY_MS } from './browser-screencast-subscriber-frame-delivery'
import type { RpcBinarySender } from '../../rpc/transports/rpc-binary-sender'

const MAX_PRE_READY_BUFFERED_EVENTS = 64

export function createScreencastProxy(
  stream: {
    sendBinary: RpcBinarySender
    emit?: (event: BrowserScreencastResult) => void
    pairedDeviceId?: string
  },
  onDelivered?: () => void
) {
  let framesOpen = false
  let eventsOpen = false
  let stopped = false
  let pendingFrame: Uint8Array | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const bufferedEvents: BrowserScreencastResult[] = []
  let releaseFrameCredit: (() => void) | null = null
  const clearRetryTimer = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const scheduleFrameRetry = (): void => {
    if (stopped || retryTimer) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!stopped && framesOpen && pendingFrame) {
        const bytes = pendingFrame
        pendingFrame = null
        deliverFrame(bytes)
      }
    }, SCREENCAST_PENDING_FRAME_RETRY_MS)
    retryTimer.unref?.()
  }

  const deliverFrame = (bytes: Uint8Array): void => {
    if (stopped) {
      return
    }
    if (!framesOpen) {
      pendingFrame = bytes
      return
    }
    const result = stream.sendBinary(bytes, { dropWhenBacklogged: true })
    if (result === 'backlogged' || result === false) {
      pendingFrame = bytes
      scheduleFrameRetry()
    } else {
      pendingFrame = null
      clearRetryTimer()
      onDelivered?.()
    }
  }

  function emit(event: BrowserScreencastResult): void {
    if (stopped) {
      return
    }
    if (eventsOpen) {
      stream.emit?.(event)
    } else if (bufferedEvents.length < MAX_PRE_READY_BUFFERED_EVENTS) {
      bufferedEvents.push(event)
    }
  }

  function stop(): void {
    stopped = true
    pendingFrame = null
    bufferedEvents.length = 0
    clearRetryTimer()
    releaseFrameCredit?.()
    releaseFrameCredit = null
    onDelivered?.()
  }

  function start(
    ready: BrowserScreencastStartResult['ready'],
    done: Promise<void>,
    close: () => void,
    acknowledge: (seq: number) => void
  ): BrowserScreencastStartResult {
    const { subscriptionId } = ready
    if (ready.frameAck && !stopped) {
      releaseFrameCredit = registerBrowserScreencastFrameCredit(
        subscriptionId,
        stream.pairedDeviceId,
        {
          canSend: () => true,
          recordSent: () => {},
          acknowledge,
          dispose: () => {}
        }
      )
    }
    return {
      subscriptionId,
      ready,
      flushPendingFrame: () => {
        framesOpen = true
        if (pendingFrame) {
          const frame = pendingFrame
          pendingFrame = null
          deliverFrame(frame)
        }
      },
      startViewerEvents: () => {
        eventsOpen = true
        while (bufferedEvents.length > 0) {
          stream.emit?.(bufferedEvents.shift()!)
        }
      },
      session: { done, stop: close, updateViewport: async () => {} }
    }
  }

  return { deliverFrame, emit, start, stop }
}
