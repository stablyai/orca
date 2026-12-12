import { useCallback, useEffect, useState } from 'react'
import { cn } from '@/lib/class-names'

function observeScrollEdgeFades(scroller: HTMLElement, read: () => void): () => void {
  let rafId: number | null = null
  const scheduleRead = (): void => {
    if (typeof requestAnimationFrame === 'undefined') {
      read()
      return
    }
    if (rafId !== null) {
      return
    }
    rafId = requestAnimationFrame(() => {
      rafId = null
      read()
    })
  }

  scroller.addEventListener('scroll', scheduleRead, { passive: true })
  const resizes = new ResizeObserver(scheduleRead)
  const observed = new Set<Element>()
  const observeContent = (): void => {
    // Only direct children can change scrollHeight; observing every descendant creates O(N) observers.
    const content = new Set<Element>([scroller, ...scroller.children])
    for (const element of observed) {
      if (!content.has(element)) {
        resizes.unobserve(element)
        observed.delete(element)
      }
    }
    for (const element of content) {
      if (!observed.has(element)) {
        resizes.observe(element)
        observed.add(element)
      }
    }
  }
  observeContent()
  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'childList' && record.target === scroller) {
        observeContent()
        break
      }
    }
    scheduleRead()
  })
  mutations.observe(scroller, { childList: true, subtree: true, characterData: true })
  return () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    scroller.removeEventListener('scroll', scheduleRead)
    resizes.disconnect()
    mutations.disconnect()
  }
}

/** Fades a scroller's clipped edges, so cut-off content reads as more to scroll, not a broken layout. */
export function useScrollEdgeFades<T extends HTMLElement>(): {
  ref: (node: T | null) => void
  className: string
  scrollable: boolean
} {
  const [scroller, setScroller] = useState<T | null>(null)
  const [fades, setFades] = useState({ top: false, bottom: false })

  const read = useCallback(() => {
    if (!scroller) {
      return
    }
    const visible = scroller.clientHeight > 0
    const top = visible && scroller.scrollTop > 1
    const bottom = visible && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 1
    setFades((current) =>
      current.top === top && current.bottom === bottom ? current : { top, bottom }
    )
  }, [scroller])

  useEffect(() => {
    if (!scroller || typeof ResizeObserver === 'undefined') {
      return
    }
    read()
    // Fixed-height wrappers can overflow when nested content grows without resizing the wrapper.
    return observeScrollEdgeFades(scroller, read)
  }, [scroller, read])

  return {
    ref: setScroller,
    scrollable: fades.top || fades.bottom,
    className: cn(
      fades.top && 'mask-t-from-[calc(100%-1.5rem)]',
      fades.bottom && 'mask-b-from-[calc(100%-1.5rem)]'
    )
  }
}
