import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BrowserScreencastFrameMetadata } from '../screencast/browser-screencast-protocol'
import { MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS } from '../screencast/browser-screencast-request-parameters'
import { shouldSurfaceBrowserError } from '../screencast/mobile-browser-frame-state'
import { browserPointerMove, browserPointerWheel } from './mobile-browser-command-operations'
import type { BrowserPageParams, RefusesBrowserInput } from './use-mobile-browser-request'
import {
  accumulateBrowserWheelDelta,
  computeBrowserFrameGeometry,
  type BrowserPoint,
  type BrowserTouchLayout,
  type BrowserWheelDelta,
  type BrowserZoomState
} from './browser-touch-geometry'
import { errorMessage } from '../../../../src/shared/errors/error-message'

type WheelTarget = {
  base: BrowserPageParams
  point: BrowserPoint
  gestureId: number
  singleTouch: boolean
}

type PendingWheelCommand = WheelTarget & BrowserWheelDelta & { scale: number }

type BrowserWheelQueueArgs = {
  client: RpcClient | null
  frameMetadataRef: { current: BrowserScreencastFrameMetadata | null }
  layoutRef: { current: BrowserTouchLayout | null }
  pageParams: () => BrowserPageParams | null
  refusesInput: RefusesBrowserInput
  setError: Dispatch<SetStateAction<string | null>>
  zoomRef: { current: BrowserZoomState }
}

// Remember per host client whether browser.mouseWheel honors inline x/y coordinates (false on older hosts).
const positionedWheelSupportByClient = new WeakMap<RpcClient, boolean>()
// Keep a single anchored drag moving across a long round trip. Other inputs stay serialized.
const MAX_IN_FLIGHT_WHEELS = 6

export function notePositionedWheelSupport(client: RpcClient): void {
  positionedWheelSupportByClient.set(client, true)
}

function sameTarget(a: WheelTarget, b: WheelTarget): boolean {
  return (
    a.gestureId === b.gestureId &&
    a.base.page === b.base.page &&
    a.base.worktree === b.base.worktree &&
    a.singleTouch === b.singleTouch &&
    (!a.singleTouch || (a.point.x === b.point.x && a.point.y === b.point.y))
  )
}

// Ignore up to two screen pixels of cross-axis drift for admission only.
function direction(axis: number, cross: number, scale: number): number {
  return Math.abs(axis) < Math.abs(cross) && Math.abs(axis) * scale <= 2 ? 0 : Math.sign(axis)
}

class WheelGeneration {
  olderPending: PendingWheelCommand | null = null
  currentPending: PendingWheelCommand | null = null
  active: PendingWheelCommand | null = null
  inFlightCount = 0
  inFlightLimit = MAX_IN_FLIGHT_WHEELS
  private sampledGesture: number | null = null
  private bestRoundTripMs = Infinity
  directionX = 0
  directionY = 0
  lastMoved: PendingWheelCommand | null = null
  lastWarnedGestureId: number | null = null
  remainder: (WheelTarget & BrowserWheelDelta) | null = null

  // Cover the link latency, then back off if serialized wheel events start queueing on the host.
  noteReply(gestureId: number, elapsedMs: number): void {
    if (this.sampledGesture !== gestureId) {
      this.sampledGesture = gestureId
      this.bestRoundTripMs = elapsedMs
      this.inFlightLimit = MAX_IN_FLIGHT_WHEELS
    }
    this.bestRoundTripMs = Math.min(this.bestRoundTripMs, elapsedMs)
    const interval = MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS
    const target = Math.ceil(this.bestRoundTripMs / interval) + 1
    if (elapsedMs > this.bestRoundTripMs + 2 * interval) {
      this.inFlightLimit--
    }
    this.inFlightLimit = Math.max(2, Math.min(this.inFlightLimit, target))
  }

  enqueue(next: PendingWheelCommand): void {
    // Only two distinct targets can wait. A returning anchor keeps its own distance.
    let pending = this.currentPending
    if (pending && !sameTarget(pending, next)) {
      const older = this.olderPending
      this.olderPending = pending
      pending = older && sameTarget(older, next) ? older : null
    }
    if (pending) {
      next.dx += pending.dx
      next.dy += pending.dy
    }
    if (next.dx === 0 && next.dy === 0) {
      this.currentPending = this.olderPending
      this.olderPending = null
    } else {
      this.currentPending = next
    }
  }
}

export function useMobileBrowserWheelQueue(args: BrowserWheelQueueArgs) {
  const { client, frameMetadataRef, layoutRef, pageParams, refusesInput, setError, zoomRef } = args
  const commandGenerationRef = useRef(0)
  const commandsMountedRef = useRef(false)
  const wheelGenerationRef = useRef<WheelGeneration | null>(null)
  const refusedGestureRef = useRef<number | null>(null)
  const retireWheels = useCallback(() => {
    wheelGenerationRef.current = null
  }, [])

  useLayoutEffect(() => {
    commandsMountedRef.current = true
    return () => {
      commandsMountedRef.current = false
      commandGenerationRef.current += 1
      retireWheels()
    }
  }, [client, pageParams, retireWheels])

  const flushPendingWheelCommand = useCallback(() => {
    const queue = wheelGenerationRef.current
    if (!queue || !client || queue.inFlightCount >= queue.inFlightLimit) {
      return
    }
    const pending = queue.olderPending ?? queue.currentPending
    if (!pending) {
      return
    }
    const positioned = positionedWheelSupportByClient.get(client) === true
    const { active } = queue
    const dirX = direction(pending.dx, pending.dy, pending.scale)
    const dirY = direction(pending.dy, pending.dx, pending.scale)
    if (
      active &&
      (!positioned ||
        !active.singleTouch ||
        !sameTarget(active, pending) ||
        queue.directionX * dirX < 0 ||
        queue.directionY * dirY < 0)
    ) {
      return
    }
    if (queue.olderPending) {
      queue.olderPending = null
    } else {
      queue.currentPending = null
    }
    // Pin both axes until all replies settle, even when they arrive out of order.
    queue.active ??= pending
    queue.directionX ||= dirX
    queue.directionY ||= dirY
    queue.inFlightCount++
    void (async () => {
      try {
        if (
          !positioned &&
          (queue.lastMoved?.gestureId !== pending.gestureId ||
            (pending.singleTouch && !sameTarget(queue.lastMoved, pending)))
        ) {
          const moveReply = await browserPointerMove.request(client, {
            ...pending.base,
            x: pending.point.x,
            y: pending.point.y
          })
          if (queue !== wheelGenerationRef.current) {
            return
          }
          browserPointerMove.interpret(moveReply)
          queue.lastMoved = pending
        }
        const sentAt = performance.now()
        const wheelReply = await browserPointerWheel.request(client, {
          ...pending.base,
          x: pending.point.x,
          y: pending.point.y,
          dx: pending.dx,
          dy: pending.dy
        })
        if (queue !== wheelGenerationRef.current) {
          return
        }
        const wheelResult: unknown = browserPointerWheel.interpret(wheelReply)
        if (positioned && pending.singleTouch) {
          queue.noteReply(pending.gestureId, performance.now() - sentAt)
        }
        if (!positionedWheelSupportByClient.has(client)) {
          positionedWheelSupportByClient.set(
            client,
            typeof wheelResult === 'object' &&
              wheelResult !== null &&
              'positioned' in wheelResult &&
              wheelResult.positioned === true
          )
        }
        setError(null)
      } catch (error) {
        const message = errorMessage(error)
        if (
          queue === wheelGenerationRef.current &&
          shouldSurfaceBrowserError(message) &&
          queue.lastWarnedGestureId !== pending.gestureId
        ) {
          queue.lastWarnedGestureId = pending.gestureId
          console.warn('[mobile-browser] mouseWheel failed:', message)
        }
      } finally {
        if (queue === wheelGenerationRef.current) {
          queue.inFlightCount--
          if (queue.inFlightCount === 0) {
            queue.active = null
            queue.directionX = queue.directionY = 0
          }
          flushPendingWheelCommand()
        }
      }
    })()
  }, [client, setError])

  const sendWheel = useCallback(
    (
      point: BrowserPoint,
      screenDx: number,
      screenDy: number,
      gestureId: number,
      singleTouch = false
    ) => {
      const base = pageParams()
      if (!commandsMountedRef.current || !client || !base) {
        return
      }
      if (refusesInput({ quiet: refusedGestureRef.current === gestureId })) {
        refusedGestureRef.current = gestureId
        return
      }
      const geometry = computeBrowserFrameGeometry(layoutRef.current, frameMetadataRef.current)
      const queue = (wheelGenerationRef.current ??= new WheelGeneration())
      const prev = queue.remainder
      const target = { base, point, gestureId, singleTouch }
      const { delta, remainder, scale } = accumulateBrowserWheelDelta(
        screenDx,
        screenDy,
        prev && sameTarget(prev, target) ? prev : { dx: 0, dy: 0 },
        geometry,
        zoomRef.current.scale
      )
      queue.remainder = Object.assign(remainder, target)
      if (delta.dx === 0 && delta.dy === 0) {
        return
      }
      queue.enqueue({ ...target, scale, ...delta })
      flushPendingWheelCommand()
    },
    [client, flushPendingWheelCommand, pageParams, refusesInput]
  )

  return { commandGenerationRef, commandsMountedRef, sendWheel, retireWheels }
}
