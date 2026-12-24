import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
  type WheelEvent
} from 'react'
import {
  fitDeviceFrameToPane,
  resolveMirroredDisplayGeometry,
  resolveVisualStreamGeometry,
  resolveDeviceFrameKind,
  type EmulatorDeviceVisualOrientation,
  type EmulatorStreamOrientation,
  type StreamSize
} from './emulator-device-frame-layout'
import {
  buildEmulatorGesturePoint,
  mapClientPointToSimulatorScreen,
  resolveEmulatorWheelDelta,
  resolveEmulatorHomeIndicatorEdge,
  resolveEmulatorPointerAction,
  type EmulatorScreenPoint,
  type EmulatorGesturePoint,
  type PointerSample
} from '../input/emulator-screen-gesture'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { PhoneHardwareButtons } from './emulator-phone-hardware-buttons'
import { EmulatorScreenSurface } from '../streaming/emulator-screen-surface'
import { useEmulatorControlStream } from '../streaming/use-emulator-control-stream'
import { scrcpyDeviceIdFromStreamUrl } from '../streaming/emulator-scrcpy-stream-url'
import { useElementSize } from '@/hooks/use-element-size'
import { useEmulatorScreenKeyboard } from '../input/use-emulator-screen-keyboard'
import { useWindowStreamVisible as useEmulatorStreamWindowVisible } from '../../../lib/window-activity/use-window-stream-visibility'
import { createHeldTouchWheelGuard } from '../input/held-touch-wheel-guard'
import { useEmulatorWheelGesture } from '../input/use-emulator-wheel-gesture'

type EmulatorDeviceFrameProps = {
  worktreeId: string | null
  deviceId?: string
  previewUrl?: string
  wsUrl?: string
  streamKey?: string
  deviceName?: string
  loading: boolean
  isLive: boolean
  visualOrientation: EmulatorDeviceVisualOrientation
  reportedOrientationRef: RefObject<EmulatorStreamOrientation | null>
  /** False when backgrounded; parks the stream with the pane's visibility. */
  isActive: boolean
  onTap: (x: number, y: number) => void
  onGesture: (points: EmulatorGesturePoint[]) => void
  onStreamLost?: (message?: string) => void
}

const MAX_GESTURE_SAMPLES = 32

type ScreenCoordinateEvent = Pick<
  PointerEvent<HTMLDivElement>,
  'clientX' | 'clientY' | 'currentTarget'
>

export function EmulatorDeviceFrame({
  worktreeId,
  deviceId,
  previewUrl,
  wsUrl,
  streamKey,
  deviceName,
  loading,
  isLive,
  visualOrientation,
  reportedOrientationRef,
  isActive,
  onTap,
  onGesture,
  onStreamLost
}: EmulatorDeviceFrameProps) {
  const t = useTranslate()
  const { ref: paneRef, size: paneSize } = useElementSize<HTMLDivElement>()
  const pointerSamplesRef = useRef<PointerSample[] | null>(null)
  const activePointerIdRef = useRef<number | null>(null)
  const liveTouchRef = useRef(false)
  const liveTouchEdgeRef = useRef<number | undefined>(undefined)
  const lastTouchPointRef = useRef<EmulatorScreenPoint | null>(null)
  const [streamError, setStreamError] = useState(false)
  const [streamSize, setStreamSize] = useState<StreamSize | null>(null)
  const [prevStream, setPrevStream] = useState({ previewUrl, streamKey })
  if (prevStream.previewUrl !== previewUrl || prevStream.streamKey !== streamKey) {
    setPrevStream({ previewUrl, streamKey })
    setStreamError(false)
    setStreamSize(null)
  }
  const windowVisibleForStream = useEmulatorStreamWindowVisible()
  const canInteract = isActive && windowVisibleForStream && isLive && !loading && !streamError
  const scrcpyDeviceId = previewUrl?.endsWith('/stream.scrcpy')
    ? (deviceId ?? null)
    : scrcpyDeviceIdFromStreamUrl(previewUrl)
  const controlStream = useEmulatorControlStream(
    wsUrl,
    canInteract,
    scrcpyDeviceId,
    reportedOrientationRef
  )
  const { connected, reportedOrientation, sendTouch } = controlStream
  const visualStreamGeometry = useMemo(
    () =>
      scrcpyDeviceId
        ? resolveMirroredDisplayGeometry(streamSize, visualOrientation)
        : resolveVisualStreamGeometry(streamSize, visualOrientation, reportedOrientation),
    [reportedOrientation, scrcpyDeviceId, streamSize, visualOrientation]
  )
  // serve-sim takes touches in raw panel coordinates, so input undoes the picture's turn.
  const inputRotation = visualStreamGeometry.streamRotation
  const {
    enableKeyboardCapture,
    handleBlur,
    handleKeyDown,
    handlePaste,
    keyboardCaptureActive,
    keyboardProxyRef,
    onKeyboardProxyCompositionEnd,
    onKeyboardProxyInput
  } = useEmulatorScreenKeyboard({ ...controlStream, canInteract, worktreeId })

  const mapEventToScreenPoint = useCallback(
    (event: ScreenCoordinateEvent): EmulatorScreenPoint | null =>
      mapClientPointToSimulatorScreen(
        { clientX: event.clientX, clientY: event.clientY },
        event.currentTarget.getBoundingClientRect(),
        visualStreamGeometry.size,
        inputRotation
      ),
    [inputRotation, visualStreamGeometry.size]
  )

  const sendGesturePoints = useCallback(
    (points: EmulatorGesturePoint[]) => {
      void onGesture(points)
    },
    [onGesture]
  )

  const [dropsWheelForHeldTouch] = useState(createHeldTouchWheelGuard)
  const { cancel: cancelWheelGesture, queue: queueWheelGesture } =
    useEmulatorWheelGesture(sendTouch)
  useEffect(cancelWheelGesture, [cancelWheelGesture, canInteract, connected, inputRotation, wsUrl])

  useEffect(
    () => () => {
      const point = lastTouchPointRef.current
      if (liveTouchRef.current && point) {
        void sendTouch(buildEmulatorGesturePoint(point, 'end', liveTouchEdgeRef.current))
      }
      liveTouchRef.current = false
      liveTouchEdgeRef.current = undefined
      lastTouchPointRef.current = null
    },
    [sendTouch]
  )

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!canInteract || event.button !== 0) {
        return
      }
      cancelWheelGesture()
      event.preventDefault()
      // Focuses the screen's keyboard proxy.
      enableKeyboardCapture()
      const point = mapEventToScreenPoint(event)
      if (!point) {
        return
      }
      activePointerIdRef.current = event.pointerId
      pointerSamplesRef.current = [{ clientX: event.clientX, clientY: event.clientY }]
      lastTouchPointRef.current = point
      liveTouchEdgeRef.current = resolveEmulatorHomeIndicatorEdge(point, inputRotation)
      // Send touch phases live; iOS gesture recognizers can ignore whole drags replayed only on pointer-up.
      liveTouchRef.current = sendTouch(
        buildEmulatorGesturePoint(point, 'begin', liveTouchEdgeRef.current)
      )
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {}
    },
    [
      cancelWheelGesture,
      canInteract,
      enableKeyboardCapture,
      inputRotation,
      mapEventToScreenPoint,
      sendTouch
    ]
  )

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const samples = pointerSamplesRef.current
      if (!samples || activePointerIdRef.current !== event.pointerId) {
        return
      }
      event.preventDefault()
      const last = samples.at(-1)
      if (last && Math.hypot(event.clientX - last.clientX, event.clientY - last.clientY) < 4) {
        return
      }
      const sample = { clientX: event.clientX, clientY: event.clientY }
      if (samples.length < MAX_GESTURE_SAMPLES - 1) {
        samples.push(sample)
      } else {
        samples[samples.length - 1] = sample
      }
      if (!liveTouchRef.current) {
        return
      }
      const point = mapEventToScreenPoint(event)
      if (point) {
        lastTouchPointRef.current = point
        void sendTouch(buildEmulatorGesturePoint(point, 'move', liveTouchEdgeRef.current))
      }
    },
    [mapEventToScreenPoint, sendTouch]
  )

  const handlePointerCancel = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current !== event.pointerId) {
        return
      }
      const point = lastTouchPointRef.current
      if (liveTouchRef.current && point) {
        void sendTouch(buildEmulatorGesturePoint(point, 'end', liveTouchEdgeRef.current))
      }
      pointerSamplesRef.current = null
      activePointerIdRef.current = null
      liveTouchRef.current = false
      liveTouchEdgeRef.current = undefined
      lastTouchPointRef.current = null
    },
    [sendTouch]
  )

  const handlePointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const samples = pointerSamplesRef.current
      if (!samples || activePointerIdRef.current !== event.pointerId) {
        return
      }
      event.preventDefault()
      pointerSamplesRef.current = null
      activePointerIdRef.current = null
      const endPoint = mapEventToScreenPoint(event) ?? lastTouchPointRef.current
      if (liveTouchRef.current) {
        if (endPoint) {
          void sendTouch(buildEmulatorGesturePoint(endPoint, 'end', liveTouchEdgeRef.current))
        }
        liveTouchRef.current = false
        liveTouchEdgeRef.current = undefined
        lastTouchPointRef.current = null
        return
      }
      liveTouchEdgeRef.current = undefined
      lastTouchPointRef.current = null
      if (!canInteract) {
        return
      }
      samples.push({ clientX: event.clientX, clientY: event.clientY })
      const action = resolveEmulatorPointerAction(
        samples,
        event.currentTarget.getBoundingClientRect(),
        visualStreamGeometry.size,
        undefined,
        inputRotation
      )
      if (!action) {
        return
      }
      if (action.kind === 'tap') {
        void onTap(action.point.x, action.point.y)
      } else {
        sendGesturePoints(action.points)
      }
    },
    [
      canInteract,
      inputRotation,
      mapEventToScreenPoint,
      onTap,
      sendGesturePoints,
      sendTouch,
      visualStreamGeometry
    ]
  )

  const handleWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (!canInteract) {
        return
      }
      const delta = resolveEmulatorWheelDelta(
        {
          clientX: event.clientX,
          clientY: event.clientY,
          deltaMode: event.deltaMode,
          deltaX: event.deltaX,
          deltaY: event.deltaY
        },
        event.currentTarget.getBoundingClientRect(),
        visualStreamGeometry.size,
        undefined,
        inputRotation
      )
      if (!delta) {
        return
      }
      event.preventDefault()
      if (dropsWheelForHeldTouch(activePointerIdRef.current !== null, event.timeStamp)) {
        return
      }
      queueWheelGesture(delta)
    },
    [canInteract, dropsWheelForHeldTouch, inputRotation, queueWheelGesture, visualStreamGeometry]
  )

  const handleStreamSize = useCallback((size: NonNullable<StreamSize>) => {
    setStreamError(false)
    setStreamSize((current) =>
      current?.width === size.width && current.height === size.height ? current : size
    )
  }, [])

  const handleStreamError = useCallback(
    (message?: string) => {
      setStreamError(true)
      onStreamLost?.(message)
    },
    [onStreamLost]
  )

  // Park inactive tabs and hidden windows to avoid frame IPC/decode churn, including over SSH, without detaching sessions.
  const showStream = isActive && isLive && windowVisibleForStream && Boolean(previewUrl)
  const streamAspectRatio = streamSize ? streamSize.width / streamSize.height : 9 / 19
  // An iOS simulator's orientation follows successful rotate requests even if portrait-locked apps keep portrait pixels.
  const screenAspectRatio = visualStreamGeometry.aspectRatio
  const frameKind = useMemo(
    () => resolveDeviceFrameKind(deviceName, streamAspectRatio),
    [deviceName, streamAspectRatio]
  )
  const frameLayout = useMemo(
    () => fitDeviceFrameToPane(paneSize, screenAspectRatio, frameKind),
    [frameKind, screenAspectRatio, paneSize]
  )

  return (
    <div
      ref={paneRef}
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted"
    >
      {showStream && controlStream.screenOn !== true && previewUrl?.endsWith('/stream.scrcpy') && (
        <Button
          variant="theme-accent"
          size="xs"
          className={
            streamSize
              ? 'absolute right-1 top-1 z-10'
              : 'absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2'
          }
          disabled={!controlStream.connected}
          onClick={() => controlStream.scrcpyKeyboard?.sendKey('wake', false)}
        >
          {t('emulator.share.wake', 'Wake screen')}
        </Button>
      )}
      <div
        className="relative"
        style={{
          width: frameLayout ? `${frameLayout.width}px` : '100%',
          maxWidth: frameLayout ? undefined : '460px',
          height: frameLayout ? `${frameLayout.height}px` : undefined
        }}
      >
        {frameLayout?.kind === 'phone' ? <PhoneHardwareButtons layout={frameLayout} /> : null}
        <div
          data-orca-emulator-frame="true"
          className="relative overflow-hidden bg-black shadow-lg ring-1 ring-black/25"
          style={{
            left: frameLayout ? `${frameLayout.hardwareOutset}px` : undefined,
            width: frameLayout ? `${frameLayout.shellWidth}px` : '100%',
            height: frameLayout ? `${frameLayout.shellHeight}px` : undefined,
            padding: frameLayout ? undefined : '10px',
            borderRadius: frameLayout ? `${frameLayout.outerRadius}px` : '54px'
          }}
        >
          <EmulatorScreenSurface
            deviceId={deviceId}
            frameLayout={frameLayout}
            isLive={isLive}
            keyboardCaptureActive={keyboardCaptureActive}
            keyboardProxyRef={keyboardProxyRef}
            loading={loading}
            onBlur={handleBlur}
            onKeyboardProxyCompositionEnd={onKeyboardProxyCompositionEnd}
            onKeyboardProxyInput={onKeyboardProxyInput}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onPointerCancel={handlePointerCancel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onStreamError={handleStreamError}
            onStreamSize={handleStreamSize}
            onWheel={handleWheel}
            previewUrl={previewUrl}
            screenAspectRatio={screenAspectRatio}
            showStream={Boolean(showStream)}
            streamError={streamError}
            streamKey={streamKey}
            streamRotation={visualStreamGeometry.streamRotation}
          />
        </div>
      </div>
    </div>
  )
}
