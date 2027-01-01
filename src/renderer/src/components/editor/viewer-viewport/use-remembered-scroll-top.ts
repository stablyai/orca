import { useLayoutEffect, type RefObject } from 'react'
import { scrollTopCache, setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'

/** Saves where `container` is scrolled to, until the returned function is called. */
export function rememberScrollTop(container: HTMLDivElement, scrollCacheKey: string): () => void {
  let throttleTimer: ReturnType<typeof setTimeout> | null = null

  const onScroll = (): void => {
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
    }
    throttleTimer = setTimeout(() => {
      setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
      throttleTimer = null
    }, 150)
  }

  container.addEventListener('scroll', onScroll, { passive: true })
  return () => {
    // A zero-height layout (Strict Mode remount, content still rendering) must not overwrite the saved position.
    if (container.scrollHeight > container.clientHeight || container.scrollTop > 0) {
      setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
    }
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
    }
    container.removeEventListener('scroll', onScroll)
  }
}

/** Saves where a viewer is scrolled to; restoring it is up to the viewer, which knows when its content is ready. */
export function useRememberedScrollTop(
  containerRef: RefObject<HTMLDivElement | null>,
  scrollCacheKey: string
): void {
  useLayoutEffect(() => {
    const container = containerRef.current
    return container ? rememberScrollTop(container, scrollCacheKey) : undefined
  }, [containerRef, scrollCacheKey])
}
