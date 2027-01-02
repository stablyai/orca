import { useEffect, useEffectEvent, type RefObject } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { distanceFromBottom, geometryOf, type ScrollGeometry } from './native-chat-autoscroll'

// A typical image strip settles within a pixel in about 250 ms.
const FOLLOW_TIME_MS = 36

export function useNativeChatTranscriptResize({
  scrollRef,
  contentRef,
  isVisibleRef,
  observeResize,
  followingRef,
  followTo,
  landing,
  animateGrowth,
  syncScrollState,
  onViewportShrink
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  contentRef: RefObject<HTMLDivElement | null>
  isVisibleRef: RefObject<boolean>
  observeResize: (geometry: ScrollGeometry) => void
  followingRef: RefObject<boolean>
  followTo: (offset?: number) => boolean
  /** A new one starts the observer over, so its first resize pins instead of gliding. */
  landing?: string
  animateGrowth: boolean
  syncScrollState: (knownGeometry?: ScrollGeometry) => ScrollGeometry | null
  onViewportShrink: (geometry: ScrollGeometry) => void
}) {
  const restoreAfterClamp = useEffectEvent(onViewportShrink)
  useEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    let viewportHeight = 0
    let frame: number | undefined
    const stop = () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
        frame = undefined
        element.removeAttribute('data-native-chat-following-growth')
      }
    }
    const start = () => {
      element.setAttribute('data-native-chat-following-growth', '')
      let lastTime = performance.now()
      let velocity = 0
      let rounding = 0
      const advance = (now: number) => {
        if (!isVisibleRef.current || !followingRef.current || !element.clientHeight) {
          stop()
          return
        }
        const geometry = geometryOf(element)
        const gap = distanceFromBottom(geometry) - rounding
        // A critically damped spring can follow a moving end without restarting or overshooting.
        const dt = Math.max(0, Math.min(now - lastTime, 32))
        lastTime = now
        const decay = Math.exp(-dt / FOLLOW_TIME_MS)
        const slope = gap / FOLLOW_TIME_MS - velocity
        const remaining = (gap + slope * dt) * decay
        if (remaining <= 1 || readPrefersReducedMotion()) {
          stop()
          followTo()
          return
        }
        velocity = (velocity + (slope * dt) / FOLLOW_TIME_MS) * decay
        const next = geometry.scrollHeight - geometry.clientHeight - remaining
        if (followTo(next)) {
          // Retain subpixel progress even when the browser rounds each scroll write.
          rounding = next - element.scrollTop
          frame = requestAnimationFrame(advance)
        } else {
          stop()
        }
      }
      frame = requestAnimationFrame(advance)
    }
    const observer = new ResizeObserver(() => {
      if (!isVisibleRef.current) {
        return
      }
      const geometry = geometryOf(element)
      observeResize(geometry)
      const previousHeight = viewportHeight
      viewportHeight = geometry.clientHeight
      if (followingRef.current) {
        if (
          animateGrowth &&
          previousHeight > 0 &&
          distanceFromBottom(geometry) > 1 &&
          !readPrefersReducedMotion()
        ) {
          if (frame === undefined) {
            start()
          }
        } else {
          stop()
          followTo()
        }
      } else if (previousHeight > viewportHeight) {
        restoreAfterClamp(geometry)
      }
      syncScrollState()
    })
    // Observe content growth as well as viewport reflows; fixed viewport size misses streaming height changes.
    observer.observe(element)
    if (contentRef.current) {
      observer.observe(contentRef.current)
      // Its padded frame's border box too: end room a floating worker pill reserves is padding.
      const frame = contentRef.current.parentElement
      if (frame && frame !== element) {
        observer.observe(frame, { box: 'border-box' })
      }
    }
    return () => {
      observer.disconnect()
      stop()
    }
  }, [
    landing,
    animateGrowth,
    contentRef,
    scrollRef,
    followTo,
    syncScrollState,
    isVisibleRef,
    observeResize,
    followingRef
  ])
}
