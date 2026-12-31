import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type {
  BrowserFrameGeometry,
  BrowserPoint,
  BrowserTouchLayout,
  BrowserZoomState
} from './browser-touch-geometry'
import type { BrowserDialogState } from '../screencast/mobile-browser-stream-events'
import type {
  BrowserPageCommandSend,
  BrowserPageParams,
  RefusesBrowserInput
} from './use-mobile-browser-request'
import type { BrowserScreencastFrameMetadata } from '../screencast/browser-screencast-protocol'
import {
  createBrowserPointerController,
  type BrowserPointerController
} from './browser-pointer-controller'
import { useMobileBrowserCommands } from './use-mobile-browser-commands'

const WHEEL_LINE_HEIGHT_PX = 16

type SendBrowserRequest = (
  send: BrowserPageCommandSend,
  options?: { showBusy?: boolean; suppressError?: boolean; timeoutMs?: number }
) => Promise<unknown | null>

type MobileBrowserInteractionArgs = {
  client: RpcClient | null
  /** True while a dialog or prompt card covers the page, so touches never reach the page under it. */
  pageCoveredRef: { current: boolean }
  frameGeometry: BrowserFrameGeometry | null
  frameMetadataRef: { current: BrowserScreencastFrameMetadata | null }
  isAppActive?: () => boolean
  layoutRef: { current: BrowserTouchLayout | null }
  onToast: (message: string, durationMs?: number) => void
  pageParams: () => BrowserPageParams | null
  refusesInput: RefusesBrowserInput
  sendBrowserRequest: SendBrowserRequest
  setDialog: Dispatch<SetStateAction<BrowserDialogState | null>>
  setError: Dispatch<SetStateAction<string | null>>
  setZoom: Dispatch<SetStateAction<BrowserZoomState>>
  zoomRef: { current: BrowserZoomState }
}

function readLocalEventPoint(surface: HTMLElement, event: MouseEvent): BrowserPoint | null {
  const rect = surface.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

function wheelDeltaInPixels(event: WheelEvent, surfaceHeight: number): { dx: number; dy: number } {
  const scale =
    event.deltaMode === 1
      ? WHEEL_LINE_HEIGHT_PX
      : event.deltaMode === 2
        ? Math.max(surfaceHeight, 1)
        : 1
  return {
    dx: Number.isFinite(event.deltaX) ? event.deltaX * scale : 0,
    dy: Number.isFinite(event.deltaY) ? event.deltaY * scale : 0
  }
}

export function useMobileBrowserInteractions(args: MobileBrowserInteractionArgs) {
  const {
    client,
    pageCoveredRef,
    frameGeometry,
    frameMetadataRef,
    isAppActive,
    layoutRef,
    onToast,
    pageParams,
    refusesInput,
    sendBrowserRequest,
    setDialog,
    setError,
    setZoom,
    zoomRef
  } = args
  const [surfaceNode, setSurfaceNode] = useState<HTMLDivElement | null>(null)
  const { mapTouchPoint, pageInput, sendDialogCommand, sendPointerClick, sendWheel, retireWheels } =
    useMobileBrowserCommands({
      client,
      frameMetadataRef,
      isAppActive,
      layoutRef,
      onToast,
      pageParams,
      refusesInput,
      sendBrowserRequest,
      setDialog,
      setError,
      zoomRef
    })

  const latestRef = useRef({
    frameGeometry,
    mapTouchPoint,
    onToast,
    sendPointerClick,
    sendWheel,
    setZoom
  })
  useLayoutEffect(() => {
    latestRef.current = {
      frameGeometry,
      mapTouchPoint,
      onToast,
      sendPointerClick,
      sendWheel,
      setZoom
    }
  }, [frameGeometry, mapTouchPoint, onToast, sendPointerClick, sendWheel, setZoom])

  const [controller] = useState<BrowserPointerController>(() =>
    createBrowserPointerController({
      getGeometry: () => latestRef.current.frameGeometry,
      getZoom: () => zoomRef.current,
      isPageCovered: () => pageCoveredRef.current,
      onZoom: (next) => {
        zoomRef.current = next
        latestRef.current.setZoom(next)
      },
      onClick: (local, button) => {
        const point = latestRef.current.mapTouchPoint(local.x, local.y)
        if (point) {
          void latestRef.current.sendPointerClick(point, button)
        }
      },
      onLongPress: (local) => {
        const point = latestRef.current.mapTouchPoint(local.x, local.y)
        if (!point) {
          return
        }
        latestRef.current.onToast(translate('browser.interactions.rightClick', 'Right click'))
        void latestRef.current.sendPointerClick(point, 'right')
      },
      onWheel: (local, screenDx, screenDy, gestureId, singleTouch) => {
        // Clamp wheel anchor to the frame so captured drags keep scrolling past letterbox edges.
        const point = latestRef.current.mapTouchPoint(local.x, local.y, { clampToFrame: true })
        if (point) {
          latestRef.current.sendWheel(point, screenDx, screenDy, gestureId, singleTouch)
        }
      }
    })
  )

  const cancelGesture = useCallback(
    (options?: { suppressUntilRelease?: boolean }) => {
      controller.cancel(options)
      retireWheels()
    },
    [controller, retireWheels]
  )

  useLayoutEffect(() => () => controller.cancel(), [client, pageParams, controller])

  useEffect(() => {
    const surface = surfaceNode
    if (!surface) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const point = readLocalEventPoint(surface, event)
      if (!point) {
        return
      }
      const accepted = controller.pointerDown({
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        button: event.button,
        isPrimary: event.isPrimary,
        x: point.x,
        y: point.y,
        now: Date.now()
      })
      if (accepted) {
        try {
          surface.setPointerCapture(event.pointerId)
        } catch {}
      }
    }
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.buttons === 0) {
        controller.pointerCancel(event.pointerId)
        return
      }
      const point = readLocalEventPoint(surface, event)
      if (!point) {
        return
      }
      controller.pointerMove({
        pointerId: event.pointerId,
        x: point.x,
        y: point.y,
        now: Date.now()
      })
    }
    const onPointerUp = (event: PointerEvent) => {
      const point = readLocalEventPoint(surface, event)
      if (!point) {
        controller.pointerCancel(event.pointerId)
        return
      }
      controller.pointerUp({
        pointerId: event.pointerId,
        x: point.x,
        y: point.y,
        now: Date.now()
      })
    }
    const onPointerCancel = (event: PointerEvent) => {
      controller.pointerCancel(event.pointerId)
    }
    const onWindowBlur = () => {
      cancelGesture()
    }
    const onWheel = (event: WheelEvent) => {
      if (pageCoveredRef.current) {
        return
      }
      // Prevent Safari/iPadOS trackpad pinch-zoom from scaling the host WebView shell.
      if (event.ctrlKey) {
        event.preventDefault()
        return
      }
      const point = readLocalEventPoint(surface, event)
      if (!point) {
        return
      }
      event.preventDefault()
      const { dx, dy } = wheelDeltaInPixels(
        event,
        layoutRef.current?.height ?? surface.clientHeight
      )
      controller.wheel({
        x: point.x,
        y: point.y,
        deltaX: dx,
        deltaY: dy,
        ctrlKey: event.ctrlKey,
        now: Date.now()
      })
    }
    // Suppress WebKit's native long-press callout and local context menu so remote right-click owns it.
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault()
    }
    surface.addEventListener('pointerdown', onPointerDown)
    surface.addEventListener('pointermove', onPointerMove)
    surface.addEventListener('pointerup', onPointerUp)
    surface.addEventListener('pointercancel', onPointerCancel)
    surface.addEventListener('lostpointercapture', onPointerCancel)
    surface.addEventListener('wheel', onWheel, { passive: false })
    surface.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      cancelGesture()
      surface.removeEventListener('pointerdown', onPointerDown)
      surface.removeEventListener('pointermove', onPointerMove)
      surface.removeEventListener('pointerup', onPointerUp)
      surface.removeEventListener('pointercancel', onPointerCancel)
      surface.removeEventListener('lostpointercapture', onPointerCancel)
      surface.removeEventListener('wheel', onWheel)
      surface.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [cancelGesture, controller, layoutRef, pageCoveredRef, surfaceNode])

  return {
    setViewportSurfaceNode: setSurfaceNode,
    cancelGesture,
    pageInput,
    sendDialogCommand
  }
}
