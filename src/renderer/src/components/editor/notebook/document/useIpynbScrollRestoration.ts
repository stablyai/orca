import { useLayoutEffect, type RefObject } from 'react'
import { scrollTopCache } from '@/lib/editor/view-state/editor-view-state-cache'
import { rememberScrollTop } from '../../viewer-viewport/use-remembered-scroll-top'

export function useIpynbScrollRestoration(
  rootRef: RefObject<HTMLDivElement | null>,
  scrollCacheKey: string,
  contentReady: boolean
): void {
  useLayoutEffect(() => {
    const container = rootRef.current
    return container ? rememberScrollTop(container, scrollCacheKey) : undefined
  }, [rootRef, scrollCacheKey, contentReady])

  useLayoutEffect(() => {
    const container = rootRef.current
    const targetScrollTop = scrollTopCache.get(scrollCacheKey)
    if (container && targetScrollTop !== undefined) {
      container.scrollTop = targetScrollTop
    }
  }, [rootRef, scrollCacheKey, contentReady])
}
