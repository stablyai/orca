import { useLayoutEffect, useRef } from 'react'
import { BoundedMap } from '#shared/collections/bounded-map'

// Session-only, so each list keeps its place across workspace switches and sidebar-tab unmounts.
const scrollTopByList = new BoundedMap<string, number>({ maxEntries: 512 })

function moveTo(scroller: HTMLElement, scrollTop: number): void {
  if (scroller.scrollTop !== scrollTop) {
    scroller.scrollTop = scrollTop
    // The browser's own event comes after this commit; virtualized rows must move within it.
    scroller.dispatchEvent(new Event('scroll'))
  }
}

/** Remembers the shared file-list scroller's position per `listKey`. */
export function useFileListScrollMemory({
  scroller,
  listKey,
  filtering,
  settled
}: {
  /** Null when the panel does not scroll itself. */
  scroller: HTMLElement | null
  listKey: string
  filtering: boolean
  /** False while rows are still loading, so a list that is too short may yet grow. */
  settled: boolean
}): void {
  const shown = useRef<{ scroller: HTMLElement; listKey: string } | null>(null)
  const pendingScrollTop = useRef<number | null>(null)

  // No deps: a restore that did not fit yet retries as renders add rows.
  useLayoutEffect(() => {
    if (scroller && (shown.current?.scroller !== scroller || shown.current.listKey !== listKey)) {
      shown.current = { scroller, listKey }
      pendingScrollTop.current = scrollTopByList.get(listKey) ?? 0
    }
    const target = pendingScrollTop.current
    if (!scroller || target === null) {
      return
    }
    if (filtering) {
      pendingScrollTop.current = null
      return
    }
    moveTo(scroller, target)
    if (settled || scroller.scrollTop >= target - 1) {
      pendingScrollTop.current = null
      // The list may have shrunk; rows that come back later must not move it.
      scrollTopByList.set(listKey, scroller.scrollTop)
    }
  })

  useLayoutEffect(() => {
    // Filter results have their own positions, and a workspace switch clears the filter.
    if (!scroller || filtering) {
      return
    }
    const remember = (): void => {
      const { scrollTop } = scroller
      if (pendingScrollTop.current !== null) {
        // An unfinished restore rests at the bottom; only the user moves away from there.
        if (scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1) {
          return
        }
        pendingScrollTop.current = null
      }
      scrollTopByList.set(listKey, scrollTop)
    }
    // Rows that load later must not move the list under a user who already acts in it.
    const keepCurrentPosition = (): void => {
      if (pendingScrollTop.current !== null) {
        pendingScrollTop.current = null
        scrollTopByList.set(listKey, scroller.scrollTop)
      }
    }
    // Clearing a filter can move the list without a scroll event.
    if (pendingScrollTop.current === null) {
      scrollTopByList.set(listKey, scroller.scrollTop)
    }
    scroller.addEventListener('scroll', remember, { passive: true })
    // Capture, so a row that stops propagation cannot hide the input.
    const userInput = { capture: true, passive: true }
    scroller.addEventListener('pointerdown', keepCurrentPosition, userInput)
    scroller.addEventListener('keydown', keepCurrentPosition, userInput)
    scroller.addEventListener('wheel', keepCurrentPosition, userInput)
    return () => {
      scroller.removeEventListener('scroll', remember)
      scroller.removeEventListener('pointerdown', keepCurrentPosition, userInput)
      scroller.removeEventListener('keydown', keepCurrentPosition, userInput)
      scroller.removeEventListener('wheel', keepCurrentPosition, userInput)
    }
  }, [scroller, listKey, filtering])
}
