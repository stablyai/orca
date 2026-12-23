import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type RefObject
} from 'react'
import { useAppStore } from '@/store/index'
import { useGuestEscape } from '@/components/browser-pane/host-guest/input/use-guest-escape'
import {
  capturePreviewScrollSnapshot,
  exitPreviewFullscreen,
  getPreviewFullscreenSurfaceId,
  hasOpenBlockingOverlay,
  restorePreviewScrollSnapshot,
  selectExitScrollSnapshot,
  shouldExitPreviewFullscreenOnEscape,
  shouldExitPreviewFullscreenOnGuestEscape,
  subscribePreviewFullscreen,
  togglePreviewFullscreen,
  type PreviewScrollSnapshot
} from './preview-fullscreen'

type PreviewFullscreenGuestEscapeOptions = {
  browserPageId: string
  hasActiveInnerMode?: boolean
}

type UsePreviewFullscreenOptions = {
  surfaceId: string | null
  enabled: boolean
  isVisible: boolean
  /** When split focus moves to another split group, exit fullscreen so the focused pane is visible. */
  isFocused?: boolean
  /** Optional root container whose scrollable viewport keeps proportional scroll across reflows. */
  containerRef?: RefObject<HTMLElement | null>
  /** Optional page-scoped guest Escape wiring for focused <webview> document previews. */
  guestEscape?: PreviewFullscreenGuestEscapeOptions
}

export function useIsPreviewFullscreenSurface(surfaceId: string | null): boolean {
  return useSyncExternalStore(
    subscribePreviewFullscreen,
    () => surfaceId !== null && getPreviewFullscreenSurfaceId() === surfaceId,
    () => false
  )
}

export function usePreviewFullscreenGuestEscape({
  browserPageId,
  isFullscreen,
  hasActiveInnerMode,
  onExitFullscreen
}: {
  browserPageId: string
  isFullscreen: boolean
  hasActiveInnerMode: boolean
  onExitFullscreen?: () => void
}): void {
  useGuestEscape(browserPageId, isFullscreen && Boolean(onExitFullscreen), () => {
    const activeModal = useAppStore.getState().activeModal
    if (
      !shouldExitPreviewFullscreenOnGuestEscape({
        activeModal,
        hasBlockingOverlay: hasOpenBlockingOverlay(),
        hasActiveInnerMode
      })
    ) {
      return
    }
    onExitFullscreen?.()
  })
}

export function usePreviewFullscreen({
  surfaceId,
  enabled,
  isVisible,
  isFocused = true,
  containerRef,
  guestEscape
}: UsePreviewFullscreenOptions): {
  isFullscreen: boolean
  toggleFullscreen: () => void
  exitFullscreen: () => void
} {
  const isFullscreen = useIsPreviewFullscreenSurface(surfaceId)
  const pendingScrollRef = useRef<PreviewScrollSnapshot | null>(null)
  const retainedEntryScrollRef = useRef<PreviewScrollSnapshot | null>(null)
  const prevFullscreenRef = useRef(isFullscreen)
  const prevFocusedRef = useRef(isFocused)

  const captureTransitionSnapshot = useCallback(
    (enteringFullscreen: boolean) => {
      const fresh = capturePreviewScrollSnapshot(containerRef?.current ?? null)
      if (enteringFullscreen) {
        retainedEntryScrollRef.current = fresh
        pendingScrollRef.current = fresh
        return
      }
      pendingScrollRef.current = selectExitScrollSnapshot(fresh, retainedEntryScrollRef.current)
      retainedEntryScrollRef.current = null
    },
    [containerRef]
  )

  useLayoutEffect(() => {
    const previous = prevFullscreenRef.current
    prevFullscreenRef.current = isFullscreen
    if (previous === isFullscreen) {
      return
    }
    const snapshot = pendingScrollRef.current
    pendingScrollRef.current = null
    if (!isFullscreen) {
      retainedEntryScrollRef.current = null
    }
    if (!snapshot) {
      return
    }
    restorePreviewScrollSnapshot(snapshot)
    // Re-apply once after the next paint in case ResizeObserver-driven viewers reflow one frame later.
    let cancelled = false
    const cancelOnUserScroll = (): void => {
      cancelled = true
    }
    snapshot.element.addEventListener('wheel', cancelOnUserScroll, { passive: true, once: true })
    snapshot.element.addEventListener('pointerdown', cancelOnUserScroll, {
      passive: true,
      once: true
    })
    const frameId = requestAnimationFrame(() => {
      if (!cancelled) {
        restorePreviewScrollSnapshot(snapshot)
      }
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frameId)
      snapshot.element.removeEventListener('wheel', cancelOnUserScroll)
      snapshot.element.removeEventListener('pointerdown', cancelOnUserScroll)
    }
  }, [isFullscreen])

  useEffect(() => {
    const previousFocused = prevFocusedRef.current
    prevFocusedRef.current = isFocused
    if (surfaceId && isFullscreen && previousFocused && !isFocused) {
      captureTransitionSnapshot(false)
      exitPreviewFullscreen(surfaceId)
    }
  }, [captureTransitionSnapshot, isFocused, isFullscreen, surfaceId])

  useEffect(() => {
    if (!surfaceId) {
      return
    }
    if (!isVisible || !enabled) {
      exitPreviewFullscreen(surfaceId)
    }
  }, [enabled, isVisible, surfaceId])

  useEffect(() => {
    if (!surfaceId) {
      return
    }
    return () => {
      pendingScrollRef.current = null
      retainedEntryScrollRef.current = null
      exitPreviewFullscreen(surfaceId)
    }
  }, [surfaceId])

  useEffect(() => {
    if (!isFullscreen || !surfaceId) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const activeModal = useAppStore.getState().activeModal
      if (
        !shouldExitPreviewFullscreenOnEscape(event, {
          activeModal,
          hasBlockingOverlay: hasOpenBlockingOverlay()
        })
      ) {
        return
      }
      event.preventDefault()
      captureTransitionSnapshot(false)
      exitPreviewFullscreen(surfaceId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [captureTransitionSnapshot, isFullscreen, surfaceId])

  const toggleFullscreen = useCallback(() => {
    if (!surfaceId || !enabled) {
      return
    }
    captureTransitionSnapshot(!isFullscreen)
    togglePreviewFullscreen(surfaceId)
  }, [captureTransitionSnapshot, enabled, isFullscreen, surfaceId])

  const exitFullscreen = useCallback(() => {
    if (!surfaceId) {
      return
    }
    captureTransitionSnapshot(false)
    exitPreviewFullscreen(surfaceId)
  }, [captureTransitionSnapshot, surfaceId])

  usePreviewFullscreenGuestEscape({
    browserPageId: guestEscape?.browserPageId ?? '',
    isFullscreen: Boolean(isFullscreen && surfaceId && guestEscape?.browserPageId),
    hasActiveInnerMode: Boolean(guestEscape?.hasActiveInnerMode),
    onExitFullscreen: exitFullscreen
  })

  return { isFullscreen, toggleFullscreen, exitFullscreen }
}
