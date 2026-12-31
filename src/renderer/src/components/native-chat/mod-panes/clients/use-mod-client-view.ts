import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { modClientCell } from './mod-client-input'
import type { ModClientView } from './use-mod-client'

const RESIZE_SETTLE_MS = 150
const STILL = '(prefers-reduced-motion: reduce)'

/** A mini-app's region in cells, and whether the window is in use and motion is wanted. */
export function useModClientView(region: RefObject<HTMLElement | null>): ModClientView | null {
  const [view, setView] = useState<ModClientView | null>(null)
  const [measure] = useState(() => () => {
    const element = region.current
    // A hidden chat measures zero; the mini-app keeps the size it had.
    if (!element || element.clientWidth === 0) {
      return
    }
    const cell = modClientCell(element)
    const next: ModClientView = {
      columns: Math.max(1, Math.floor(element.clientWidth / cell.width)),
      rows: Math.max(1, Math.floor(element.clientHeight / cell.height)),
      focused: document.hasFocus(),
      still: window.matchMedia(STILL).matches
    }
    setView((current) =>
      current !== null && JSON.stringify(current) === JSON.stringify(next) ? current : next
    )
  })
  useLayoutEffect(() => {
    const element = region.current
    if (!element) {
      return
    }
    measure()
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(measure, RESIZE_SETTLE_MS)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [measure, region])
  useEffect(() => {
    const still = window.matchMedia(STILL)
    window.addEventListener('focus', measure)
    window.addEventListener('blur', measure)
    still.addEventListener('change', measure)
    return () => {
      window.removeEventListener('focus', measure)
      window.removeEventListener('blur', measure)
      still.removeEventListener('change', measure)
    }
  }, [measure])
  return view
}
