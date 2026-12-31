import { useCallback, useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { useMobileScreenReaderOn } from '../platform/accessibility/use-mobile-screen-reader-on'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import type { AnnouncementPage } from './announcement'

/** Which page shows. Pages turn by themselves until the person touches the sheet. */
export function useAnnouncementPages(pages: readonly AnnouncementPage[]) {
  const reduceMotion = useReduceMotion()
  // A web view always says yes, so there a screen reader stops the pages by moving to one of the controls.
  const screenReader = useMobileScreenReaderOn() && Platform.OS !== 'web'
  const [page, setPage] = useState(0)
  const [touched, setTouched] = useState(false)
  const moving = !reduceMotion && !screenReader
  const turning = moving && !touched && pages.length > 1
  const last = pages.length - 1
  const ms = pages[page]?.ms ?? 0
  useEffect(() => {
    if (!turning || page >= last) {
      return
    }
    const timer = setTimeout(() => setPage(page + 1), ms)
    return () => clearTimeout(timer)
  }, [turning, page, last, ms])
  const onTouched = useCallback(() => setTouched(true), [])
  const goTo = useCallback(
    (next: number) => {
      setTouched(true)
      setPage(Math.max(0, Math.min(last, next)))
    },
    [last]
  )
  return { page, moving, turning, onTouched, goTo }
}
