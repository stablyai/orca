import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BrowserScreencastFrameMetadata } from '../screencast/browser-screencast-protocol'
import { shouldSurfaceBrowserError } from '../screencast/mobile-browser-frame-state'
import { browserPointerMove, browserPointerWheel } from './mobile-browser-command-operations'
import type { BrowserPageParams } from './use-mobile-browser-request'
import {
  accumulateBrowserWheelDelta,
  computeBrowserFrameGeometry,
  type BrowserPoint,
  type BrowserTouchLayout,
  type BrowserZoomState
} from './browser-touch-geometry'

type PendingWheelCommand = {
  base: BrowserPageParams
  point: BrowserPoint
  gestureId: number
  singleTouch: boolean
  scale: number
  dx: number
  dy: number
}

type BrowserWheelQueueArgs = {
  client: RpcClient | null
  frameMetadataRef: { current: BrowserScreencastFrameMetadata | null }
  layoutRef: { current: BrowserTouchLayout | null }
  pageParams: () => BrowserPageParams | null
  setError: Dispatch<SetStateAction<string | null>>
  zoomRef: { current: BrowserZoomState }
}

// Remember per host client whether browser.mouseWheel honors inline x/y coordinates (false on older hosts).
const positionedWheelSupportByClient = new WeakMap<RpcClient, boolean>()

function sameTarget(a: PendingWheelCommand, b: PendingWheelCommand): boolean {
  return (
    a.gestureId === b.gestureId &&
    a.base.page === b.base.page &&
    a.base.worktree === b.base.worktree &&
    a.point.x === b.point.x &&
    a.point.y === b.point.y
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
  directionX = 0
  directionY = 0
  lastMoved: PendingWheelCommand | null = null
  lastWarnedGestureId: number | null = null
  remainder: (BrowserPoint & { gestureId: number; dx: number; dy: number }) | null = null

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
      next.singleTouch &&= pending.singleTouch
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
  const { client, frameMetadataRef, layoutRef, pageParams, setError, zoomRef } = args
  const commandGenerationRef = useRef(0)
  const commandsMountedRef = useRef(false)
  const wheelGenerationRef = useRef<WheelGeneration | null>(null)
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
    if (!queue || !client || queue.inFlightCount >= 2) {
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
        !pending.singleTouch ||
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
    // Pin both axes until all replies settle, even when the second reply arrives first.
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
        const message = error instanceof Error ? error.message : String(error)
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
      const geometry = computeBrowserFrameGeometry(layoutRef.current, frameMetadataRef.current)
      const queue = (wheelGenerationRef.current ??= new WheelGeneration())
      const prev = queue.remainder
      const sameBurst = prev?.gestureId === gestureId && prev.x === point.x && prev.y === point.y
      const { delta, remainder, scale } = accumulateBrowserWheelDelta(
        screenDx,
        screenDy,
        sameBurst ? prev : { dx: 0, dy: 0 },
        geometry,
        zoomRef.current.scale
      )
      queue.remainder = { x: point.x, y: point.y, gestureId, ...remainder }
      if (delta.dx === 0 && delta.dy === 0) {
        return
      }
      queue.enqueue({ base, point, gestureId, singleTouch, scale, ...delta })
      flushPendingWheelCommand()
    },
    [client, flushPendingWheelCommand, pageParams]
  )

  return { commandGenerationRef, commandsMountedRef, sendWheel, retireWheels }
}
