import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type RefObject
} from 'react'
import { useAppStore } from '@/store/index'
import {
  capturePreviewScrollSnapshot,
  exitPreviewFullscreen,
  getPreviewFullscreenSurfaceId,
  hasOpenBlockingOverlay,
  restorePreviewScrollSnapshot,
  shouldExitPreviewFullscreenOnEscape,
  subscribePreviewFullscreen,
  togglePreviewFullscreen,
  type PreviewScrollSnapshot
} from './preview-fullscreen'

type UsePreviewFullscreenOptions = {
  surfaceId: string | null
  enabled: boolean
  isVisible: boolean
  /** Optional root container whose scrollable viewport keeps proportional scroll across reflows. */
  containerRef?: RefObject<HTMLElement | null>
}

export function useIsPreviewFullscreenSurface(surfaceId: string | null): boolean {
  return useSyncExternalStore(
    subscribePreviewFullscreen,
    () => surfaceId !== null && getPreviewFullscreenSurfaceId() === surfaceId,
    () => false
  )
}

export function usePreviewFullscreen({
  surfaceId,
  enabled,
  isVisible,
  containerRef
}: UsePreviewFullscreenOptions): {
  isFullscreen: boolean
  toggleFullscreen: () => void
  exitFullscreen: () => void
} {
  const isFullscreen = useIsPreviewFullscreenSurface(surfaceId)
  const pendingScrollRef = useRef<PreviewScrollSnapshot | null>(null)
  const prevFullscreenRef = useRef(isFullscreen)

  const snapshotScroll = useCallback(() => {
    pendingScrollRef.current = capturePreviewScrollSnapshot(containerRef?.current ?? null)
  }, [containerRef])

  useLayoutEffect(() => {
    const previous = prevFullscreenRef.current
    prevFullscreenRef.current = isFullscreen
    if (previous === isFullscreen) {
      return
    }
    const snapshot = pendingScrollRef.current
    pendingScrollRef.current = null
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
      snapshotScroll()
      exitPreviewFullscreen(surfaceId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isFullscreen, snapshotScroll, surfaceId])

  const toggleFullscreen = useCallback(() => {
    if (!surfaceId || !enabled) {
      return
    }
    snapshotScroll()
    togglePreviewFullscreen(surfaceId)
  }, [enabled, snapshotScroll, surfaceId])

  const exitFullscreen = useCallback(() => {
    if (!surfaceId) {
      return
    }
    snapshotScroll()
    exitPreviewFullscreen(surfaceId)
  }, [snapshotScroll, surfaceId])

  return { isFullscreen, toggleFullscreen, exitFullscreen }
}
