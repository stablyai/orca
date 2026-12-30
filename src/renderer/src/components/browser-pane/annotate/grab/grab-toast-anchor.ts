import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject
} from 'react'
import { imageCopyFailedMessage } from '@/lib/clipboard/images/clipboard-image-copy'
import type {
  BrowserGrabPayload,
  GrabIntent
} from '../../../../../../shared/browser/element-grab/browser-grab-types'
import {
  mapGuestRectToContainer,
  type OverlayRectSource
} from '../../describe-page/browser-annotation-geometry'
import type {
  BrowserPageGrabToastState,
  ShowGrabToast
} from '../../describe-page/browser-page-types'
import { screenshottedGrabToastMessage } from './grab-toast-messages'
import type { GrabModeHook } from './useGrabMode'

/** Places the grab toast beside the target element without covering it, falling back to container center. */
export function resolveGrabToastPosition(
  payload: BrowserGrabPayload | null | undefined,
  container: OverlayRectSource | null,
  guestSurface: OverlayRectSource | null
): { x: number; y: number; below: boolean } {
  const containerRect = container?.getBoundingClientRect()
  if (payload) {
    const rect = mapGuestRectToContainer(
      payload.target.rectViewport,
      containerRect,
      guestSurface?.getBoundingClientRect(),
      payload.page.viewportWidth
    )
    const elementBottom = rect.y + rect.height
    const below = elementBottom + 52 < (containerRect?.height ?? 0)
    return { x: rect.x + rect.width / 2, y: below ? elementBottom : rect.y, below }
  }
  return {
    x: containerRect ? containerRect.width / 2 : 0,
    y: containerRect ? containerRect.height / 2 : 0,
    below: true
  }
}

export function useGrabToastState({
  mountedRef,
  containerRef,
  guestSurfaceRef,
  grabRef,
  grabIntentRef,
  pendingAnnotationPayloadRef,
  claimGrabToast
}: {
  mountedRef: MutableRefObject<boolean>
  containerRef: RefObject<OverlayRectSource | null>
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  grabRef: MutableRefObject<GrabModeHook>
  grabIntentRef: MutableRefObject<GrabIntent>
  pendingAnnotationPayloadRef: MutableRefObject<BrowserGrabPayload | null>
  claimGrabToast: () => void
}) {
  const grabToastTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [grabToast, setGrabToast] = useState<BrowserPageGrabToastState | null>(null)

  useEffect(() => () => clearTimeout(grabToastTimerRef.current), [])

  const clearGrabToast = useCallback(() => {
    claimGrabToast()
    clearTimeout(grabToastTimerRef.current)
    setGrabToast(null)
  }, [claimGrabToast])

  const dismissGrabToast = useCallback(() => {
    clearGrabToast()
    if (
      grabRef.current.state === 'confirming' &&
      !(grabIntentRef.current === 'annotate' && pendingAnnotationPayloadRef.current)
    ) {
      grabRef.current.rearm()
    }
  }, [clearGrabToast, grabIntentRef, grabRef, pendingAnnotationPayloadRef])

  const showGrabToast = useCallback<ShowGrabToast>(
    (message, type, payload, copied = false) => {
      if (!mountedRef.current) {
        return
      }
      const { x, y, below } = resolveGrabToastPosition(
        payload,
        containerRef.current,
        guestSurfaceRef.current
      )
      claimGrabToast()
      clearTimeout(grabToastTimerRef.current)
      setGrabToast({ message, type, x, y, below, payload: payload ?? null, copied })
      grabToastTimerRef.current = setTimeout(() => dismissGrabToast(), 2000)
    },
    [claimGrabToast, containerRef, dismissGrabToast, guestSurfaceRef, mountedRef]
  )

  const showGrabScreenshotToast = useCallback(
    (copied: boolean, payload: BrowserGrabPayload): void =>
      copied
        ? showGrabToast(screenshottedGrabToastMessage(), 'success', payload)
        : showGrabToast(imageCopyFailedMessage(), 'error', payload),
    [showGrabToast]
  )

  return {
    grabToast,
    setGrabToast,
    grabToastTimerRef,
    clearGrabToast,
    dismissGrabToast,
    showGrabToast,
    showGrabScreenshotToast
  }
}
