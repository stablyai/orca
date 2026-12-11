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

// Retires queued wheel work with its pane/client so departed owners cannot drain into a live one.
export function useMobileBrowserWheelQueue(args: BrowserWheelQueueArgs) {
  const { client, frameMetadataRef, layoutRef, pageParams, setError, zoomRef } = args
  const pendingWheelCommandRef = useRef<PendingWheelCommand | null>(null)
  const wheelCommandInFlightRef = useRef(false)
  const commandGenerationRef = useRef(0)
  const commandsMountedRef = useRef(false)
  const lastMovedGestureIdRef = useRef<number | null>(null)
  const lastWarnedGestureIdRef = useRef<number | null>(null)
  const wheelRemainderRef = useRef<{ page: string; gestureId: number; dx: number; dy: number }>({
    page: '',
    gestureId: -1,
    dx: 0,
    dy: 0
  })

  useLayoutEffect(() => {
    commandsMountedRef.current = true
    lastMovedGestureIdRef.current = null
    lastWarnedGestureIdRef.current = null
    wheelRemainderRef.current = { page: '', gestureId: -1, dx: 0, dy: 0 }
    return () => {
      commandsMountedRef.current = false
      commandGenerationRef.current += 1
      pendingWheelCommandRef.current = null
      wheelCommandInFlightRef.current = false
      wheelRemainderRef.current = { page: '', gestureId: -1, dx: 0, dy: 0 }
    }
  }, [client, pageParams])

  const flushPendingWheelCommand = useCallback(() => {
    if (!commandsMountedRef.current || wheelCommandInFlightRef.current) {
      return
    }
    const pending = pendingWheelCommandRef.current
    if (!pending || !client) {
      return
    }
    pendingWheelCommandRef.current = null
    wheelCommandInFlightRef.current = true
    const generation = commandGenerationRef.current
    void (async () => {
      try {
        // Position the cursor before scrolling until this host confirms inline x/y support so older hosts never scroll a stale target.
        if (
          positionedWheelSupportByClient.get(client) !== true &&
          lastMovedGestureIdRef.current !== pending.gestureId
        ) {
          const moveReply = await browserPointerMove.request(client, {
            ...pending.base,
            x: pending.point.x,
            y: pending.point.y
          })
          browserPointerMove.interpret(moveReply)
          lastMovedGestureIdRef.current = pending.gestureId
          if (generation !== commandGenerationRef.current) {
            return
          }
        }
        const wheelReply = await browserPointerWheel.request(client, {
          ...pending.base,
          x: pending.point.x,
          y: pending.point.y,
          dx: pending.dx,
          dy: pending.dy
        })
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
        if (generation === commandGenerationRef.current) {
          setError(null)
        }
      } catch (error) {
        // Scroll bursts race navigation; keep the live stream, but log non-transient failures for diagnostics.
        const message = error instanceof Error ? error.message : String(error)
        if (
          generation === commandGenerationRef.current &&
          shouldSurfaceBrowserError(message) &&
          lastWarnedGestureIdRef.current !== pending.gestureId
        ) {
          lastWarnedGestureIdRef.current = pending.gestureId
          console.warn('[mobile-browser] mouseWheel failed:', message)
        }
      } finally {
        if (generation === commandGenerationRef.current) {
          wheelCommandInFlightRef.current = false
          flushPendingWheelCommand()
        }
      }
    })()
  }, [client])

  const sendWheel = useCallback(
    (point: BrowserPoint, screenDx: number, screenDy: number, gestureId: number) => {
      const base = pageParams()
      if (!commandsMountedRef.current || !client || !base) {
        return
      }
      const geometry = computeBrowserFrameGeometry(layoutRef.current, frameMetadataRef.current)
      const prev = wheelRemainderRef.current
      const sameBurst = prev.page === base.page && prev.gestureId === gestureId
      const { delta, remainder } = accumulateBrowserWheelDelta(
        screenDx,
        screenDy,
        sameBurst ? prev : { dx: 0, dy: 0 },
        geometry,
        zoomRef.current.scale
      )
      wheelRemainderRef.current = { page: base.page, gestureId, ...remainder }
      if (delta.dx === 0 && delta.dy === 0) {
        return
      }
      const pending = pendingWheelCommandRef.current
      pendingWheelCommandRef.current =
        pending && pending.base.page === base.page && pending.gestureId === gestureId
          ? {
              base,
              point,
              gestureId,
              dx: pending.dx + delta.dx,
              dy: pending.dy + delta.dy
            }
          : { base, point, gestureId, ...delta }
      flushPendingWheelCommand()
    },
    [client, flushPendingWheelCommand, pageParams]
  )

  return { commandGenerationRef, commandsMountedRef, sendWheel }
}
