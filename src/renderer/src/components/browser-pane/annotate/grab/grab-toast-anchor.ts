import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction
} from 'react'
import { imageCopyFailedMessage } from '@/lib/clipboard/images/clipboard-image-copy'
import type {
  BrowserGrabPayload,
  GrabIntent
} from '#shared/browser/element-grab/browser-grab-types'
import {
  mapGuestRectToContainer,
  type BrowserOverlayViewport,
  type OverlayRectSource
} from '../../describe-page/browser-annotation-geometry'
import type {
  BrowserPageGrabToastState,
  ShowGrabToast
} from '../../describe-page/browser-page-types'
import { screenshottedGrabToastMessage } from './grab-toast-messages'
import { grabToastMovedAway } from './grab-toast-scroll'
import type { GrabModeHook } from './useGrabMode'

/** Places the grab toast beside the target element without covering it, falling back to container center. */
function resolveGrabToastPosition(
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
  claimGrabToast,
  scroller,
  overlayViewport,
  setBrowserOverlayViewport
}: {
  mountedRef: MutableRefObject<boolean>
  containerRef: RefObject<OverlayRectSource | null>
  guestSurfaceRef: RefObject<OverlayRectSource | null>
  grabRef: MutableRefObject<GrabModeHook>
  grabIntentRef: MutableRefObject<GrabIntent>
  pendingAnnotationPayloadRef: MutableRefObject<BrowserGrabPayload | null>
  claimGrabToast: () => void
  scroller?: HTMLDivElement | null
  overlayViewport?: BrowserOverlayViewport
  setBrowserOverlayViewport: Dispatch<SetStateAction<BrowserOverlayViewport>>
}) {
  const grabToastTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const toastBaselineGuestRef = useRef<BrowserOverlayViewport['guest']>(undefined)
  const lastGuestRef = useRef<BrowserOverlayViewport['guest']>(undefined)
  const [grabToast, setGrabToast] = useState<BrowserPageGrabToastState | null>(null)

  useEffect(() => () => clearTimeout(grabToastTimerRef.current), [])

  const clearGrabToast = useCallback(() => {
    claimGrabToast()
    clearTimeout(grabToastTimerRef.current)
    toastBaselineGuestRef.current = undefined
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

  // The pane scroller moves the guest surface itself (preset sizes), so the toast's target moves in the container too.
  useEffect(() => {
    if (!grabToast || grabToast.type === 'error' || !scroller) {
      return
    }
    const handleScroll = (): void => dismissGrabToast()
    scroller.addEventListener('scroll', handleScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', handleScroll)
  }, [dismissGrabToast, grabToast, scroller])

  // The guest bridge reports its scroll events and the target's live rect; a moved target retires the toast at once.
  // Pane-only overlay updates keep the same guest object, so only a new guest report counts as movement.
  useEffect(() => {
    const guest = overlayViewport?.guest
    if (!guest || guest === lastGuestRef.current) {
      return
    }
    lastGuestRef.current = guest
    if (!grabToast?.payload || grabToast.type === 'error') {
      return
    }
    // The first position after the message appears is the baseline; scrolling before the message
    // (for example while writing an annotation note) must not dismiss it at once.
    if (!toastBaselineGuestRef.current) {
      toastBaselineGuestRef.current = guest
      return
    }
    if (!grabToastMovedAway(toastBaselineGuestRef.current, guest, grabToast.payload.target.isFixed)) {
      return
    }
    dismissGrabToast()
  }, [dismissGrabToast, grabToast, overlayViewport])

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
      toastBaselineGuestRef.current = undefined
      if (type !== 'error' && !pendingAnnotationPayloadRef.current) {
        // Identical guest reports are deduplicated by state identity; drop the old guest so the report
        // emitted for this toast is observable even when its geometry did not change.
        setBrowserOverlayViewport((current) =>
          current.guest ? { ...current, guest: undefined } : current
        )
      }
      setGrabToast({ message, type, x, y, below, payload: payload ?? null, copied })
      grabToastTimerRef.current = setTimeout(() => dismissGrabToast(), 2000)
    },
    [
      claimGrabToast,
      containerRef,
      dismissGrabToast,
      guestSurfaceRef,
      mountedRef,
      pendingAnnotationPayloadRef,
      setBrowserOverlayViewport
    ]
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
