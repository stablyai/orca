import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useWindowDimensions, type SectionList, type SectionListData } from 'react-native'

type WithId = { row: { worktreeId: string; isActive?: boolean } }

type ScrollToIndexFailure = { averageItemLength: number; index: number }

const ROW_HEIGHT = 63
// The bars above and below the rows.
const CHROME_HEIGHT = 200
// Not there by then, the list opens at its top: unmeasured rows never hold it back longer. A page still
// starting up spends much of this before its first try.
const PLACE_WITHIN_MS = 700
// Drawn in one go on the way to the active row; one further down takes more goes.
const PLACE_AT_ONCE = 80
// Drawn past it, to fill the screen below.
const ROWS_BELOW = 10

type Target = { worktreeId: string; itemsAbove: number }

/** Where the active row sits, or null when the list's first screen already shows it. */
function activeRowBelow(
  sections: readonly { data: readonly WithId[] }[],
  firstScreen: number
): Target | null {
  let above = 0
  for (const [footers, section] of sections.entries()) {
    const at = section.data.findIndex((item) => item.row.isActive)
    if (at !== -1) {
      const rowsAbove = above + at + 1
      return rowsAbove > firstScreen
        ? { worktreeId: section.data[at]!.row.worktreeId, itemsAbove: rowsAbove + footers }
        : null
    }
    above += section.data.length + 1
  }
  return null
}

/**
 * Opens the list on the active workspace when that starts off screen, before the list is seen. Once per
 * mount: from then on only the person moves it.
 */
export function useActiveWorktreeScroll<T extends WithId, S>(
  sections: readonly (SectionListData<T, S> & { data: readonly T[] })[],
  enabled: boolean
): {
  sectionListRef: React.RefObject<SectionList<T, S> | null>
  onScrollToIndexFailed: (info: ScrollToIndexFailure) => void
  cancelScrollRetry: () => void
  /** The list is still on its way to its first place, so it stays unseen. */
  placing: boolean
  /** How much the list draws at a time: more while unseen, to be there in fewer goes. */
  drawing: { initialNumToRender: number; maxToRenderPerBatch: number; windowSize: number }
} {
  const sectionListRef = useRef<SectionList<T, S>>(null)
  const { height } = useWindowDimensions()
  const [opened, setOpened] = useState<{ target: Target | null } | null>(null)
  if (enabled && opened === null && sections.some((section) => section.data.length > 0)) {
    const firstScreen = Math.floor((height - CHROME_HEIGHT) / ROW_HEIGHT)
    setOpened({ target: activeRowBelow(sections, firstScreen) })
  }
  const place = enabled ? (opened?.target ?? null) : null
  const target = place?.worktreeId ?? null
  const settle = useCallback(
    () => setOpened((last) => (last?.target ? { target: null } : last)),
    []
  )

  // The list's own commit: an index past its end throws.
  const sectionsRef = useRef(sections)
  useLayoutEffect(() => {
    sectionsRef.current = sections
  }, [sections])
  const missed = useRef(false)
  useEffect(() => {
    if (target === null) {
      return
    }
    const until = Date.now() + PLACE_WITHIN_MS
    let frame = 0
    const step = () => {
      const rowsOf = sectionsRef.current
      const sectionIndex = rowsOf.findIndex(({ data }) =>
        data.some((item) => item.row.worktreeId === target)
      )
      const row = rowsOf[sectionIndex]?.data.findIndex((item) => item.row.worktreeId === target)
      missed.current = false
      if (row !== undefined) {
        sectionListRef.current?.scrollToLocation({
          sectionIndex,
          // Item 0 is the section header.
          itemIndex: row + 1,
          viewPosition: 0.5,
          animated: false
        })
      }
      if (missed.current && Date.now() < until) {
        frame = requestAnimationFrame(step)
        return
      }
      if (missed.current) {
        sectionListRef.current?.getScrollResponder()?.scrollTo({ y: 0, animated: false })
      }
      settle()
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [target, settle])

  const onScrollToIndexFailed = useCallback((info: ScrollToIndexFailure) => {
    missed.current = true
    // An unmeasured row is outside the render window, so move the window there first.
    if (info.averageItemLength > 0) {
      sectionListRef.current
        ?.getScrollResponder()
        ?.scrollTo({ y: info.averageItemLength * info.index, animated: false })
    }
  }, [])

  return {
    sectionListRef,
    onScrollToIndexFailed,
    cancelScrollRetry: settle,
    placing: place !== null,
    drawing: place
      ? {
          initialNumToRender: Math.min(place.itemsAbove + ROWS_BELOW, PLACE_AT_ONCE),
          maxToRenderPerBatch: PLACE_AT_ONCE,
          windowSize: 21
        }
      : { initialNumToRender: 16, maxToRenderPerBatch: 12, windowSize: 7 }
  }
}
