import { useLayoutEffect } from 'react'
import { markdownDomScrollTarget } from './markdown-preview-dom-reading-position'
import {
  scrollTopCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'

export function useMarkdownPreviewScrollViewport({
  foundation,
  scrollCacheKey,
  restorePixels = true
}: {
  foundation: MarkdownPreviewFoundation
  restorePixels?: boolean
  scrollCacheKey: string
}): void {
  const { rootRef, bodyRef, readingPositionRef, renderedContent, scrollMarks } = foundation

  useLayoutEffect(() => {
    const container = rootRef.current
    if (!container) {
      return
    }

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
      // Why: StrictMode's zero-height mount must not clobber a valid cached position.
      if (container.scrollHeight > container.clientHeight || container.scrollTop > 0) {
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
      }
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
      }
      container.removeEventListener('scroll', onScroll)
    }
  }, [rootRef, scrollCacheKey])

  useLayoutEffect(() => {
    const container = rootRef.current
    if (!restorePixels || !container) {
      return
    }
    // Why: an unconsumed restore mark would claim a later user scroll to the same offset.
    const consumeMark = (event: Event): void => {
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
      scrollMarks.consume(event, container.scrollTop, maxScrollTop)
    }
    container.addEventListener('scroll', consumeMark, { passive: true })
    return () => container.removeEventListener('scroll', consumeMark)
  }, [rootRef, restorePixels, scrollMarks])

  useLayoutEffect(() => {
    const container = rootRef.current
    if (!restorePixels || !container) {
      return
    }
    const targetScrollTop =
      markdownDomScrollTarget(
        container,
        bodyRef.current,
        renderedContent,
        readingPositionRef.current
      ) ?? scrollTopCache.get(scrollCacheKey)
    readingPositionRef.current = null
    if (targetScrollTop === undefined) {
      return
    }

    let frameId = 0
    let attempts = 0

    const tryRestore = (): void => {
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
      const nextScrollTop = Math.min(targetScrollTop, maxScrollTop)
      const previousScrollTop = container.scrollTop
      container.scrollTop = nextScrollTop
      if (container.scrollTop !== previousScrollTop) {
        scrollMarks.mark(container.scrollTop)
      }

      if (Math.abs(container.scrollTop - targetScrollTop) <= 1 || maxScrollTop >= targetScrollTop) {
        return
      }

      attempts += 1
      if (attempts < 30) {
        frameId = window.requestAnimationFrame(tryRestore)
      }
    }

    tryRestore()
    return () => window.cancelAnimationFrame(frameId)
  }, [
    rootRef,
    bodyRef,
    readingPositionRef,
    scrollCacheKey,
    renderedContent,
    restorePixels,
    scrollMarks
  ])
}
