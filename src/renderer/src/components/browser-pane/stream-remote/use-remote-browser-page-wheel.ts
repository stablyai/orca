import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { isRemoteBrowserPageMissingError } from './stream/remote-browser-stream-errors'
import { hostPositionsWheel, sendPositionedMouseWheelRpc } from './remote-browser-positioned-mouse'
import type { RemoteBrowserStreamLifecycle } from './stream/remote-browser-stream-lifecycle'
import type { RemoteBrowserOperationToken } from './stream/remote-browser-stream-tokens'
import type {
  LatestRemoteBrowserInput,
  RemoteBrowserInputQueue
} from './remote-browser-input-queue'
import {
  WHEEL_DELTA_LINE,
  WHEEL_DELTA_PAGE,
  type PendingRemoteBrowserWheel,
  type RemoteBrowserPaneNotice,
  type RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'
import { remoteBrowserWheelZoomDirection } from './use-remote-browser-page-zoom'
import type { BrowserPageZoomDirection } from '#shared/browser/site-settings/browser-page-zoom'

// The phone's limit too; it leaves room among the eight calls a host answers at once.
const MAX_WHEELS_IN_FLIGHT = 6
const FRAME_MS = 16

// A trackpad drifts a pixel or two sideways; that must not split one scroll.
function heading(axis: number, cross: number): number {
  return Math.abs(axis) <= 2 && Math.abs(axis) < Math.abs(cross) ? 0 : Math.sign(axis)
}

/** One spot, one direction: the host may apply such wheels in any order. */
function isSameScroll(a: PendingRemoteBrowserWheel, b: PendingRemoteBrowserWheel): boolean {
  const x = heading(a.dx, a.dy) * heading(b.dx, b.dy)
  const y = heading(a.dy, a.dx) * heading(b.dy, b.dx)
  return (
    a.pageId === b.pageId &&
    a.operationToken.generation === b.operationToken.generation &&
    a.point.x === b.point.x &&
    a.point.y === b.point.y &&
    Math.min(x, y) >= 0 &&
    Math.max(x, y) > 0
  )
}

/** Fills the round trip with wheels, and shrinks while replies come late so a slow host builds no backlog. */
class WheelWindow {
  private readonly inFlight = new Set<PendingRemoteBrowserWheel>()
  private limit = MAX_WHEELS_IN_FLIGHT
  private bestReplyMs = Infinity

  admits(next: PendingRemoteBrowserWheel): boolean {
    return (
      this.inFlight.size + 1 <= this.limit &&
      hostPositionsWheel(next.target.environmentId) &&
      [...this.inFlight].every((sent) => isSameScroll(sent, next))
    )
  }

  async track(wheel: PendingRemoteBrowserWheel, reply: Promise<void>): Promise<void> {
    const ahead = this.inFlight.size
    this.inFlight.add(wheel)
    const sentAt = performance.now()
    await reply
    this.inFlight.delete(wheel)
    const replyMs = performance.now() - sentAt
    const late = replyMs > this.bestReplyMs + 3 * FRAME_MS
    // Alone, or late behind just one other, a wheel times the link rather than a pile-up.
    const timesLink = ahead === 0 || (ahead === 1 && late)
    this.bestReplyMs = timesLink ? replyMs : Math.min(this.bestReplyMs, replyMs)
    const wanted = Math.min(MAX_WHEELS_IN_FLIGHT, Math.floor(this.bestReplyMs / FRAME_MS) + 1)
    this.limit = Math.max(2, Math.min(wanted, this.limit + (late ? -1 : 1 / this.limit)))
  }
}

export function useRemoteBrowserPageWheel({
  busy,
  imageRef,
  remoteViewportRef,
  hasFrame,
  runtimeTarget,
  lifecycle,
  runtimeWorktree,
  getRemoteImagePoint,
  inputQueue,
  createRemoteOperationToken,
  isCurrentRemoteOperationToken,
  closeMissingRemotePage,
  scheduleRemoteTabInfoRefresh,
  setPaneNotice,
  requestZoom
}: {
  busy: boolean
  imageRef: React.RefObject<HTMLImageElement | null>
  remoteViewportRef: React.RefObject<HTMLDivElement | null>
  hasFrame: boolean
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  lifecycle: RemoteBrowserStreamLifecycle
  runtimeWorktree: string
  getRemoteImagePoint: (event: {
    clientX: number
    clientY: number
  }) => { x: number; y: number } | null
  inputQueue: RemoteBrowserInputQueue
  createRemoteOperationToken: (remotePageId?: string | null) => RemoteBrowserOperationToken | null
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  closeMissingRemotePage: (remotePageId?: string | null) => void
  scheduleRemoteTabInfoRefresh: (token: RemoteBrowserOperationToken, delayMs?: number) => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
  /** Null when the host can't zoom, so zoom gestures scroll as they always did there. */
  requestZoom: ((direction: BrowserPageZoomDirection, gesture?: 'key' | 'wheel') => void) | null
}): void {
  const sendWheel = async (wheel: PendingRemoteBrowserWheel): Promise<void> => {
    const { target, pageId, operationToken, point, dx, dy } = wheel
    if (!isCurrentRemoteOperationToken(operationToken)) {
      return
    }
    try {
      await sendPositionedMouseWheelRpc({
        target,
        worktree: runtimeWorktree,
        pageId,
        point,
        dx,
        dy
      })
      scheduleRemoteTabInfoRefresh(operationToken, 400)
    } catch (error) {
      if (isCurrentRemoteOperationToken(operationToken)) {
        if (isRemoteBrowserPageMissingError(error)) {
          closeMissingRemotePage(pageId)
          return
        }
        setPaneNotice({
          kind: 'consequence',
          text: error instanceof Error ? error.message : 'Remote scroll failed.'
        })
      }
    }
  }
  const sendWheelRef = useRef(sendWheel)
  useLayoutEffect(() => {
    sendWheelRef.current = sendWheel
  })
  const wheelRef = useRef<LatestRemoteBrowserInput<PendingRemoteBrowserWheel> | null>(null)
  useEffect(() => {
    const wheelWindow = new WheelWindow()
    // Deltas aimed at the same page add up; a new page or stream generation starts over.
    const wheel = inputQueue.latest<PendingRemoteBrowserWheel>({
      perFrame: true,
      merge: (pending, next) =>
        pending?.target.environmentId === next.target.environmentId &&
        pending.pageId === next.pageId &&
        pending.operationToken.generation === next.operationToken.generation
          ? { ...next, dx: pending.dx + next.dx, dy: pending.dy + next.dy }
          : next,
      mayOverlap: (value) => wheelWindow.admits(value),
      send: (value) => wheelWindow.track(value, sendWheelRef.current(value))
    })
    wheelRef.current = wheel
    return () => {
      wheel.dispose()
      wheelRef.current = null
    }
  }, [inputQueue])

  const handleRemoteScreenshotWheel = useCallback(
    (event: WheelEvent): void => {
      const zoomDirection = requestZoom ? remoteBrowserWheelZoomDirection(event) : null
      if (requestZoom && zoomDirection) {
        event.preventDefault()
        requestZoom(zoomDirection, 'wheel')
        return
      }
      if (busy) {
        event.preventDefault()
        return
      }
      const target = runtimeTarget()
      const pageId = lifecycle.tokens.remotePage
      const operationToken = pageId ? createRemoteOperationToken(pageId) : null
      const point = getRemoteImagePoint(event)
      if (!target || !pageId || !operationToken || !point) {
        return
      }
      event.preventDefault()
      setPaneNotice(null)
      const deltaMultiplier =
        event.deltaMode === WHEEL_DELTA_LINE
          ? 16
          : event.deltaMode === WHEEL_DELTA_PAGE
            ? (remoteViewportRef.current?.clientHeight ?? 800)
            : 1
      const dx = Math.round(event.deltaX * deltaMultiplier)
      const dy = Math.round(event.deltaY * deltaMultiplier)
      if (dx === 0 && dy === 0) {
        return
      }
      wheelRef.current?.push({ target, pageId, operationToken, point, dx, dy })
    },
    [
      busy,
      createRemoteOperationToken,
      getRemoteImagePoint,
      lifecycle,
      remoteViewportRef,
      requestZoom,
      runtimeTarget,
      setPaneNotice
    ]
  )

  useEffect(() => {
    const image = imageRef.current
    if (!image || !hasFrame) {
      return
    }
    // Why: React binds wheel listeners passively in Chromium, so bind natively non-passive to preventDefault scroll.
    image.addEventListener('wheel', handleRemoteScreenshotWheel, { passive: false })
    return () => image.removeEventListener('wheel', handleRemoteScreenshotWheel)
  }, [hasFrame, handleRemoteScreenshotWheel, imageRef])
}
