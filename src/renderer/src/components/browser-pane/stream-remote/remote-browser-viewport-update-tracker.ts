import { decodeBrowserScreencastFrame } from '../../../../../shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastViewportUpdatedResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  areRemoteViewportSizesNear,
  type RemoteBrowserStreamSubscription,
  type RemoteBrowserStreamToken,
  type RemoteBrowserViewportSize
} from './remote-browser-stream-tokens'

export const REMOTE_BROWSER_VIEWPORT_UPDATE_CONFIRM_TIMEOUT_MS = 10_000

type PendingViewportUpdate = {
  token: RemoteBrowserStreamToken
  generation: number
  requestedSize: RemoteBrowserViewportSize
  previousSize: RemoteBrowserViewportSize | null
  deviceScaleFactor: number
  timer: ReturnType<typeof setTimeout>
}

function clampViewportBound(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Owns the stream's confirmed viewport and any in-flight binary `UpdateViewport` confirmation/fallback. */
export class RemoteBrowserViewportUpdateTracker {
  private confirmedSize: RemoteBrowserViewportSize | null = null
  private pending: PendingViewportUpdate | null = null
  private generation = 0

  constructor(private readonly onConfirmed?: (token: RemoteBrowserStreamToken) => void) {}

  setConfirmed(size: RemoteBrowserViewportSize | null): void {
    this.clearPending()
    this.confirmedSize = size
  }

  reset(): void {
    this.clearPending()
    this.confirmedSize = null
  }

  clearPending(): void {
    if (this.pending) {
      clearTimeout(this.pending.timer)
      this.pending = null
    }
  }

  isNearTarget(next: RemoteBrowserViewportSize): boolean {
    return areRemoteViewportSizesNear(this.pending?.requestedSize ?? this.confirmedSize, next)
  }

  /** Applies a viewport change in-place over binary control or triggers `onFallback` to reopen. */
  requestUpdate(args: {
    current: RemoteBrowserStreamSubscription | null
    pageId: string
    nextViewportSize: RemoteBrowserViewportSize | null
    deviceScaleFactor: number
    isCurrentSubscription: (subscription: RemoteBrowserStreamSubscription) => boolean
    onFallback: (subscription: RemoteBrowserStreamSubscription) => void
  }): boolean {
    const { current, pageId, nextViewportSize, deviceScaleFactor } = args
    if (
      !current ||
      current.token.remotePageId !== pageId ||
      !nextViewportSize ||
      this.isNearTarget(nextViewportSize) ||
      !args.isCurrentSubscription(current)
    ) {
      return false
    }
    const triggerFallback = (): void => {
      if (args.isCurrentSubscription(current)) {
        args.onFallback(current)
      }
    }
    const sendResult = current.updateViewport?.(nextViewportSize, deviceScaleFactor) ?? null
    if (!sendResult) {
      triggerFallback()
      return true
    }
    this.clearPending()
    const generation = ++this.generation
    const fallbackIfCurrent = (): void => {
      if (this.pending?.generation !== generation) {
        return
      }
      this.clearPending()
      triggerFallback()
    }
    const timer = setTimeout(fallbackIfCurrent, REMOTE_BROWSER_VIEWPORT_UPDATE_CONFIRM_TIMEOUT_MS)
    this.pending = {
      token: current.token,
      generation,
      requestedSize: nextViewportSize,
      previousSize: this.confirmedSize,
      deviceScaleFactor,
      timer
    }
    void sendResult.then((sent) => {
      if (!sent) {
        fallbackIfCurrent()
      }
    })
    return true
  }

  confirmFromEvent(
    token: RemoteBrowserStreamToken,
    event: BrowserScreencastViewportUpdatedResult
  ): boolean {
    const pending = this.pending
    if (!pending || pending.token !== token || !this.matchesViewportUpdatedEvent(pending, event)) {
      return false
    }
    this.clearPending()
    this.confirmedSize = pending.requestedSize
    this.onConfirmed?.(token)
    return true
  }

  confirmFromFrame(token: RemoteBrowserStreamToken, bytes: Uint8Array<ArrayBufferLike>): boolean {
    const pending = this.pending
    if (!pending || pending.token !== token) {
      return false
    }
    // Only infer confirmation from frame dimensions when width/height changed; an old in-flight frame matches unchanged dimensions.
    const dimensionsChanged =
      !pending.previousSize ||
      Math.abs(pending.previousSize.width - pending.requestedSize.width) > 3 ||
      Math.abs(pending.previousSize.height - pending.requestedSize.height) > 3
    if (!dimensionsChanged) {
      return false
    }
    const frame = decodeBrowserScreencastFrame(bytes)
    const deviceWidth = frame?.metadata.deviceWidth
    const deviceHeight = frame?.metadata.deviceHeight
    if (deviceWidth === undefined || deviceHeight === undefined) {
      return false
    }
    const expectedWidth = clampViewportBound(pending.requestedSize.width, 320, 3840)
    const expectedHeight = clampViewportBound(pending.requestedSize.height, 240, 2160)
    if (
      Math.abs(deviceWidth - expectedWidth) <= 3 &&
      Math.abs(deviceHeight - expectedHeight) <= 3
    ) {
      this.clearPending()
      this.confirmedSize = pending.requestedSize
      this.onConfirmed?.(token)
      return true
    }
    return false
  }

  private matchesViewportUpdatedEvent(
    pending: PendingViewportUpdate,
    event: BrowserScreencastViewportUpdatedResult
  ): boolean {
    const expectedWidth = clampViewportBound(pending.requestedSize.width, 320, 3840)
    const expectedHeight = clampViewportBound(pending.requestedSize.height, 240, 2160)
    const expectedDsf = Math.min(
      4,
      Math.max(1, pending.requestedSize.device?.deviceScaleFactor ?? pending.deviceScaleFactor)
    )
    const expectedMobile = pending.requestedSize.device?.mobile === true
    if (event.viewportWidth !== undefined && Math.abs(event.viewportWidth - expectedWidth) > 3) {
      return false
    }
    if (event.viewportHeight !== undefined && Math.abs(event.viewportHeight - expectedHeight) > 3) {
      return false
    }
    if (
      event.deviceScaleFactor !== undefined &&
      Math.abs(event.deviceScaleFactor - expectedDsf) > 0.01
    ) {
      return false
    }
    if (event.mobile !== undefined && event.mobile !== expectedMobile) {
      return false
    }
    return true
  }
}
