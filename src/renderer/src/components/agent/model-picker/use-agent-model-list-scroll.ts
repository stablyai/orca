import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/** Lighting a row redraws the list, so it waits for the scroll to pause. */
const SETTLE_MS = 120

/** Opens the list on the picked row, and lights the row a scroll leaves under a resting pointer. */
export function useAgentModelListScroll(
  list: RefObject<HTMLDivElement | null>,
  searching: boolean,
  /** Changes with whatever can move the picked row. */
  contentKey: string,
  onRowUnderPointer: () => void
) {
  const browsed = useRef(false)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Opens on the picked row and follows it only until the user looks around.
  useLayoutEffect(() => {
    const scroller = list.current
    if (!scroller || browsed.current) {
      return
    }
    const row = searching
      ? null
      : scroller.querySelector<HTMLElement>('[cmdk-item][data-current="true"]')
    if (!row) {
      scroller.scrollTo({ top: 0 })
      return
    }
    const box = scroller.getBoundingClientRect()
    const at = row.getBoundingClientRect()
    const heading = row.closest('[role="group"][data-jump]')?.firstElementChild
    const covered = heading instanceof HTMLElement ? heading.offsetHeight : 0
    if (at.top < box.top + covered || at.bottom > box.bottom) {
      scroller.scrollBy({ top: at.top - box.top - Math.max(covered, (box.height - at.height) / 2) })
    }
  }, [list, searching, contentKey])

  useEffect(() => {
    const scroller = list.current
    if (!scroller) {
      return
    }
    const lightRow = (): void => {
      if (!pointer.current) {
        return
      }
      const { x: clientX, y: clientY } = pointer.current
      const row = document.elementFromPoint(clientX, clientY)?.closest('[cmdk-item]')
      if (row && scroller.contains(row) && row.getAttribute('data-selected') !== 'true') {
        onRowUnderPointer()
        row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX, clientY }))
      }
    }
    const onScroll = (): void => {
      clearTimeout(settling.current)
      if (pointer.current) {
        settling.current = setTimeout(lightRow, SETTLE_MS)
      }
    }
    const onWheel = (): void => {
      browsed.current = true
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      clearTimeout(settling.current)
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', onWheel)
    }
  }, [list, onRowUnderPointer])

  return {
    browse: (): void => {
      browsed.current = true
    },
    /** Before a group folds, whose rows are about to go from above the ones in view. */
    backToHeading: (key: string): void => {
      browsed.current = true
      pointer.current = null
      const scroller = list.current
      const group = scroller?.querySelector(`[data-jump="${CSS.escape(key)}"]`)
      if (scroller && group) {
        const above = group.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        scroller.scrollBy({ top: Math.min(0, above) })
      }
    },
    /** A new search starts from the top again; that scroll must not light the row under the pointer. */
    restart: (): void => {
      browsed.current = false
      pointer.current = null
    },
    /** Where the pointer rests; `null` once it left or keys took over. */
    rest: (at: { clientX: number; clientY: number } | null): void => {
      // Moving lights rows by itself, and may be crossing one on its way to the card.
      clearTimeout(settling.current)
      pointer.current = at && { x: at.clientX, y: at.clientY }
    }
  }
}
